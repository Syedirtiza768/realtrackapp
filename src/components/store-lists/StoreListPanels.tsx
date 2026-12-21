import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Drawer, Notice, PrimaryButton, btn, field, fmtMoney, useAction, useLoad } from '../stock/stockUi';
import { PhotoPreviewPanel, TemplateSelect } from './PhotoTemplates';
import {
  marketplace, storeListApi,
  type PriceAction, type PriceRule, type PriceRounding, type PublishResult, type SetPricesResult, type StoreListItem, type StoreListStore,
} from './storeListApi';

const parts = (n: number) => `${n.toLocaleString()} part${n === 1 ? '' : 's'}`;
type PanelProps = { org: string; store: StoreListStore; onClose: () => void; onDone: () => void };

const ROUNDINGS: Array<[PriceRounding, string]> = [
  ['none', 'No rounding'], ['0.99', 'Up to the next .99'], ['0.95', 'Up to the next .95'], ['whole', 'Up to a whole number'],
];

export function describeRule(rule: PriceRule, currency: string): string {
  const bits = [
    rule.percent ? `${rule.percent > 0 ? '+' : ''}${rule.percent}%` : null,
    rule.amount ? `${rule.amount > 0 ? '+' : '−'}${fmtMoney(Math.abs(rule.amount), currency)}` : null,
    rule.rounding !== 'none' ? ROUNDINGS.find(([v]) => v === rule.rounding)?.[1].toLowerCase() : null,
    rule.minimum != null ? `at least ${fmtMoney(rule.minimum, currency)}` : null,
  ].filter(Boolean);
  return bits.length ? `PIM price ${bits.join(', ')}` : 'PIM price, unchanged';
}

/** The store's price rule. */
export function PriceRulePanel({ org, store, onClose, onDone }: PanelProps) {
  const { currency } = marketplace(store.marketplaceId);
  const [had, setHad] = useState(false);
  const [form, setForm] = useState({ percent: '0', amount: '0', rounding: 'none' as PriceRounding, minimum: '' });
  const [loading, setLoading] = useState(true);
  const { busy, error, run, setError } = useAction();

  useEffect(() => {
    const controller = new AbortController();
    storeListApi.rule(org, store.storeId, controller.signal)
      .then(({ rule }) => {
        if (controller.signal.aborted) return;
        if (rule) {
          setHad(true);
          setForm({ percent: String(rule.percent), amount: String(rule.amount), rounding: rule.rounding, minimum: rule.minimum == null ? '' : String(rule.minimum) });
        }
        setLoading(false);
      })
      .catch((err: Error) => { if (!controller.signal.aborted) { setError(err.message); setLoading(false); } });
    return () => controller.abort();
  }, [org, store.storeId, setError]);

  const set = (patch: Partial<typeof form>) => setForm((cur) => ({ ...cur, ...patch }));

  async function save(rule: PriceRule | null) {
    const out = await run(() => storeListApi.setRule(org, store.storeId, rule));
    if (out) { onDone(); onClose(); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void save({ percent: Number(form.percent) || 0, amount: Number(form.amount) || 0, rounding: form.rounding, minimum: form.minimum ? Number(form.minimum) : null });
  }

  return (
    <Drawer title="Price rule" subtitle={store.storeName} onClose={onClose}>
      {loading ? <p role="status" className="text-sm">Loading…</p> : (
        <form className="space-y-4" onSubmit={submit}>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Works out this store's price from the PIM price in {currency}. A price you type for a part wins over the rule.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm font-medium">Percent up or down
              <input className={field} type="number" step="0.01" min="-90" max="1000" value={form.percent} onChange={(e) => set({ percent: e.target.value })} />
            </label>
            <label className="text-sm font-medium">Amount up or down ({currency})
              <input className={field} type="number" step="0.01" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
            </label>
            <label className="text-sm font-medium">Rounding
              <select className={field} value={form.rounding} onChange={(e) => set({ rounding: e.target.value as PriceRounding })}>
                {ROUNDINGS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium">Lowest price ({currency})
              <input className={field} type="number" step="0.01" min="0.01" value={form.minimum} placeholder="None" onChange={(e) => set({ minimum: e.target.value })} />
            </label>
          </div>
          <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            The rule is used the next time a part is published to this store, from here or from the Catalog. Listings already live keep their price until you send the new one.
          </p>
          <Notice error={error} />
          <div className="flex flex-wrap gap-2">
            <PrimaryButton type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save rule'}</PrimaryButton>
            {had && <button type="button" className={btn} disabled={busy} onClick={() => void save(null)}>Remove rule</button>}
            <button type="button" className={btn} onClick={onClose}>Cancel</button>
          </div>
        </form>
      )}
    </Drawer>
  );
}

/** Sets this store's own price for the chosen parts. */
export function PricePanel({ org, store, items, onClose, onDone }: PanelProps & { items: StoreListItem[] }) {
  const { currency } = marketplace(store.marketplaceId);
  const one = items.length === 1 ? items[0] : null;
  const [action, setAction] = useState<PriceAction>(one ? 'set' : 'percent');
  const [value, setValue] = useState(one?.storePrice != null ? String(one.storePrice) : '');
  const [ask, setAsk] = useState<SetPricesResult | null>(null);
  const { busy, error, run, setError } = useAction();
  const options: Array<[PriceAction, string]> = [
    ['set', one ? 'Type a price' : 'Same price for all'], ['percent', 'PIM price plus or minus a percentage'], ['amount', 'PIM price plus or minus an amount'], ['reset', 'Go back to the store rule or PIM price'],
  ];

  async function save(confirmLow: boolean) {
    if (action !== 'reset' && (value.trim() === '' || !Number.isFinite(Number(value)))) return setError('Enter a number.');
    const out = await run(() => storeListApi.setPrices(org, store.storeId, items.map((i) => i.catalogProductId), action, action === 'reset' ? undefined : Number(value), confirmLow));
    if (!out) return;
    if (out.needsConfirmation) return setAsk(out);
    onDone();
    onClose();
  }

  return (
    <Drawer title={one ? 'Set price' : `Set prices for ${parts(items.length)}`} subtitle={one ? [one.sku, one.title].filter(Boolean).join(' · ') : store.storeName} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(!!ask); }}>
        {one && <p className="text-sm text-slate-600 dark:text-slate-300">PIM price: {fmtMoney(one.pimPrice, currency)}</p>}
        <fieldset className="space-y-2">
          <legend className="sr-only">How to set the price</legend>
          {options.map(([v, label]) => (
            <label key={v} className="flex items-center gap-2 text-sm">
              <input type="radio" name="price-action" checked={action === v} onChange={() => { setAction(v); setAsk(null); if (v !== 'set') setValue(''); }} />{label}
            </label>
          ))}
        </fieldset>
        {action !== 'reset' && (
          <label className="block text-sm font-medium">{action === 'percent' ? 'Percent (−10 lowers it)' : `${action === 'set' ? 'Price' : 'Amount (−5 lowers it)'} in ${currency}`}
            <input className={field} type="number" step="0.01" min={action === 'set' ? '0.01' : undefined} value={value} autoFocus onChange={(e) => { setValue(e.target.value); setAsk(null); }} />
          </label>
        )}
        {ask && (
          <div role="alert" className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <p className="font-medium">{parts(ask.lowCount)} would be more than 30% under the PIM price:</p>
            <ul className="list-inside list-disc text-xs">
              {ask.low.map((l) => <li key={l.sku}>{l.sku}: {fmtMoney(l.pimPrice, currency)} → {fmtMoney(l.price, currency)}</li>)}
              {ask.lowCount > ask.low.length && <li>and {ask.lowCount - ask.low.length} more</li>}
            </ul>
          </div>
        )}
        <p className="text-xs text-slate-500">Only this store changes. Listings already live keep their eBay price until you send the new one.</p>
        <Notice error={error} />
        <div className="flex gap-2">
          <PrimaryButton type="submit" disabled={busy}>{busy ? 'Saving…' : ask ? `Save ${ask.lowCount === 1 ? 'this low price' : 'these low prices'}` : 'Save'}</PrimaryButton>
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Drawer>
  );
}

/**
 * Live parts whose own store price (typed or by rule) differs from eBay's.
 * Parts without one are left out, so choosing a page of live parts cannot
 * reset them all to the PIM price.
 */
export const priceToSend = (i: StoreListItem) =>
  i.stage === 'live' && i.priceSource !== 'pim' && i.storePrice != null && i.priceSendStatus !== 'queued'
  && (i.livePrice == null || Math.abs(Number(i.livePrice) - i.storePrice) >= 0.005);

/** Shows old and new, then changes the price of live listings. */
export function SendPricesPanel({ org, store, items, onClose, onDone }: PanelProps & { items: StoreListItem[] }) {
  const { currency } = marketplace(store.marketplaceId);
  const { busy, error, run } = useAction();
  const [skipped, setSkipped] = useState<number | null>(null);
  async function send() {
    const out = await run(() => storeListApi.sendPrices(org, store.storeId, items.map((i) => ({ catalogProductId: i.catalogProductId, price: i.storePrice! }))));
    if (!out) return;
    onDone();
    if (out.skipped) setSkipped(out.skipped); else onClose();
  }
  return (
    <Drawer title={`Change ${items.length === 1 ? 'the price' : `${items.length} prices`} on eBay`} subtitle={store.storeName} onClose={onClose}>
      <div className="space-y-4">
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full text-sm">
            <thead><tr>{['Part', 'On eBay now', 'New price'].map((h) => <th key={h} scope="col" className="px-3 py-2 text-left text-xs font-semibold text-slate-500">{h}</th>)}</tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id} className="border-t border-slate-200 dark:border-slate-800">
                  <td className="px-3 py-2">{i.sku}</td>
                  <td className="px-3 py-2 tabular-nums">{fmtMoney(i.livePrice, i.liveCurrency ?? currency)}</td>
                  <td className="px-3 py-2 font-medium tabular-nums">{fmtMoney(i.storePrice, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500">This changes live listings. Each one is read back from eBay to make sure the new price shows. eBay can refuse a price rise while the listing is in a sale.</p>
        <Notice error={error} message={skipped ? `${parts(skipped)} skipped because the price or the listing changed meanwhile. Close this and check the list.` : null} />
        <div className="flex gap-2">
          {skipped == null && <PrimaryButton disabled={busy} onClick={() => void send()}>{busy ? 'Sending…' : `Change ${items.length === 1 ? 'it' : `${items.length} prices`} on eBay`}</PrimaryButton>}
          <button type="button" className={btn} onClick={onClose}>{skipped == null ? 'Cancel' : 'Close'}</button>
        </div>
      </div>
    </Drawer>
  );
}

function Line({ children }: { children: ReactNode }) {
  return <li className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-800 dark:bg-slate-900">{children}</li>;
}

/** Checks the chosen parts, and publishes the ready ones when asked. */
export function PublishPanel({ org, store, items, onClose, onDone }: PanelProps & { items: StoreListItem[] }) {
  const { busy, error, run } = useAction();
  const [doing, setDoing] = useState<'check' | 'publish'>('check');
  const [result, setResult] = useState<(PublishResult & { published: boolean }) | null>(null);
  const [refused, setRefused] = useState<Array<{ sku: string | null; reason: string }>>([]);
  const setup = useLoad((signal) => storeListApi.photoSetup(org, store.storeId, signal), [org, store.storeId]).data;
  // Parts that already have their own choice keep it unless a new one is made.
  const own = new Set(items.map((i) => i.photoTemplate ?? 'default'));
  const [template, setTemplate] = useState(own.size === 1 ? [...own][0] : 'keep');
  const [previewing, setPreviewing] = useState<string | null>(null);
  const withPhotos = items.find((i) => i.photoCount > 0);
  const start = async (publish: boolean) => {
    setDoing(publish ? 'publish' : 'check');
    const ids = items.map((i) => i.catalogProductId);
    const out = await run(async () => {
      const unlisted = items.filter((i) => !i.id).map((i) => i.catalogProductId);
      if (unlisted.length) setRefused((await storeListApi.add(org, store.storeId, { kind: 'products', ids: unlisted })).blocked);
      if (template !== 'keep') await storeListApi.chooseTemplate(org, store.storeId, ids, template);
      return (publish ? storeListApi.publish : storeListApi.check)(org, store.storeId, ids);
    });
    if (!out) return;
    setResult({ ...out, published: publish });
    onDone();
  };
  const ready = result ? (result.published ? result.queued ?? 0 : result.ready ?? 0) : 0;
  return (
    <Drawer title={`Publish ${parts(items.length)}`} subtitle={`${store.storeName} · ${marketplace(store.marketplaceId).label}`} onClose={onClose}>
      <div className="space-y-4">
        {!result && <p className="text-sm text-slate-600 dark:text-slate-300">
          Every part is checked first: photo, title, category, condition, price, stock and policies. Ready parts are listed on eBay at this store's price. The rest stay in the list with the reason.
        </p>}
        {setup && !result?.published && (setup.templates.length > 0 || setup.closingImages.length > 0) && (
          <div className="space-y-2">
            {template === 'keep' ? (
              <p className="text-sm">These parts use different photo templates. <button type="button" className="text-blue-700 underline dark:text-blue-300" onClick={() => setTemplate('default')}>Use one for all</button></p>
            ) : <TemplateSelect setup={setup} value={template} onChange={setTemplate} label="Photo template" />}
            {setup.closingImages.length > 0 && <p className="text-xs text-slate-500">{setup.closingImages.length} closing photo{setup.closingImages.length === 1 ? ' is' : 's are'} added at the end.</p>}
            {withPhotos && <button type="button" className={btn} onClick={() => setPreviewing(withPhotos.catalogProductId)}>Preview photos of {withPhotos.sku ?? 'the first part'}</button>}
          </div>
        )}
        {refused.length > 0 && <Line>
          <p className="font-medium text-amber-700 dark:text-amber-300">{parts(refused.length)} can't be sold on eBay yet</p>
          <ul className="mt-1 text-xs text-slate-600 dark:text-slate-300">{refused.map((r) => <li key={`${r.sku}${r.reason}`}><span className="font-medium">{r.sku}</span>: {r.reason}</li>)}</ul>
        </Line>}
        {result && (
          <ul className="space-y-2">
            <Line><span className="font-medium">{result.published ? `${parts(ready)} being published` : `${parts(ready)} ready`}</span>{result.published && ready > 0 && <span className="block text-xs text-slate-500">The list updates as eBay answers.</span>}</Line>
            {result.held.length > 0 && <Line>
              <p className="font-medium text-amber-700 dark:text-amber-300">{parts(result.held.length)} need{result.held.length === 1 ? 's' : ''} work</p>
              <ul className="mt-1 max-h-72 space-y-1 overflow-y-auto text-xs text-slate-600 dark:text-slate-300">
                {result.held.map((h) => <li key={h.catalogProductId}><span className="font-medium">{h.sku}</span>: {h.reasons.join('; ')}</li>)}
              </ul>
            </Line>}
            {result.alreadyLive > 0 && <Line>{parts(result.alreadyLive)} already live here, so not published again</Line>}
            {result.publishing > 0 && <Line>{parts(result.publishing)} already being published</Line>}
            {result.soldOut > 0 && <Line>{parts(result.soldOut)} with no stock</Line>}
          </ul>
        )}
        <Notice error={error} />
        <div className="flex flex-wrap gap-2">
          {!result?.published && <PrimaryButton disabled={busy || (!!result && !ready)} onClick={() => void start(true)}>
            {busy && doing === 'publish' ? 'Checking and publishing…' : result ? `Publish ${parts(ready)} to eBay` : 'Publish ready parts to eBay'}</PrimaryButton>}
          {!result && <button type="button" className={btn} disabled={busy} onClick={() => void start(false)}>{busy && doing === 'check' ? 'Checking…' : 'Check only'}</button>}
          <button type="button" className={btn} onClick={onClose}>{result?.published ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
      {previewing && setup && <PhotoPreviewPanel org={org} store={store} catalogProductId={previewing} setup={setup} onClose={() => setPreviewing(null)} />}
    </Drawer>
  );
}
