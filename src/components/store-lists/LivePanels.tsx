import { useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { toProxyUrl } from '../../lib/imageUrl';
import { Drawer, Notice, PrimaryButton, Thumb, btn, field, fmtMoney, useAction, useLoad } from '../stock/stockUi';
import {
  storeListApi,
  type LiveChangeRequest, type LiveDetails, type LiveFields, type Policies, type PhotoSetup, type StoreListStore,
} from './storeListApi';

/** Changing listings that are live on eBay. Every change is queued, sent and read back by the server. */

type Base = { org: string; store: StoreListStore; onClose: () => void; /** The request was queued. */ onQueued: (batchId: string) => void };
export const listings = (n: number) => `${n.toLocaleString()} listing${n === 1 ? '' : 's'}`;

function useChange({ org, store, onClose, onQueued }: Base) {
  const action = useAction();
  async function send(change: LiveChangeRequest) {
    const out = await action.run(() => storeListApi.changeLive(org, store.storeId, change));
    if (!out) return;
    if (!out.queued) {
      action.setError('Nothing was sent: another change to this listing is still being carried out. Try again in a minute.');
      return;
    }
    onQueued(out.batchId);
    onClose();
  }
  return { ...action, send };
}

export function PolicySelects({ policies, value, onChange, keep }: {
  policies: Policies;
  value: { shippingPolicyId?: string; returnPolicyId?: string; paymentPolicyId?: string };
  onChange: (next: { shippingPolicyId?: string; returnPolicyId?: string; paymentPolicyId?: string }) => void;
  /** Text of the "leave it" choice. */
  keep: string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {([['shippingPolicyId', 'Shipping', policies.shipping], ['returnPolicyId', 'Returns', policies.return], ['paymentPolicyId', 'Payment', policies.payment]] as const).map(([key, label, list]) => (
        <label key={key} className="block text-sm font-medium">{label}
          <select className={field} value={value[key] ?? ''} onChange={(e) => onChange({ ...value, [key]: e.target.value || undefined })}>
            <option value="">{keep}</option>
            {list.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isDefault ? ' (default)' : ''}</option>)}
          </select>
        </label>
      ))}
    </div>
  );
}

function PhotoOrder({ urls, onChange }: { urls: string[]; onChange: (next: string[]) => void }) {
  const [adding, setAdding] = useState('');
  const move = (i: number, by: number) => {
    const next = [...urls];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  const ok = /^https:\/\/\S+$/.test(adding.trim());
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Photos ({urls.length} of 24)</legend>
      <ol className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {urls.map((url, i) => (
          <li key={url} className="space-y-1 rounded-lg border border-slate-200 bg-white p-1.5 dark:border-slate-800 dark:bg-slate-900">
            <img src={toProxyUrl(url)} alt={`Photo ${i + 1}`} referrerPolicy="no-referrer" className="aspect-square w-full rounded object-contain" />
            <div className="flex items-center justify-between text-xs text-slate-500">
              <button type="button" aria-label={`Move photo ${i + 1} earlier`} disabled={i === 0} className="p-1 disabled:opacity-30" onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></button>
              {i + 1}
              <button type="button" aria-label={`Move photo ${i + 1} later`} disabled={i === urls.length - 1} className="p-1 disabled:opacity-30" onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></button>
              <button type="button" aria-label={`Remove photo ${i + 1}`} disabled={urls.length === 1} className="p-1 text-red-600 disabled:opacity-30" onClick={() => onChange(urls.filter((_, x) => x !== i))}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          </li>
        ))}
      </ol>
      {urls.length < 24 && (
        <div className="flex items-end gap-2">
          <label className="flex-1 text-sm">Add a photo by its web address
            <input className={field} type="url" value={adding} placeholder="https://…" onChange={(e) => setAdding(e.target.value)} />
          </label>
          <button type="button" className={btn} disabled={!ok || urls.includes(adding.trim())} onClick={() => { onChange([...urls, adding.trim()]); setAdding(''); }}><Plus className="h-4 w-4" /> Add</button>
        </div>
      )}
    </fieldset>
  );
}

type SpecificRow = { name: string; value: string };
const toRows = (s: Record<string, string[]>): SpecificRow[] => Object.entries(s).map(([name, values]) => ({ name, value: values.join('; ') }));
const toSpecifics = (rows: SpecificRow[]) => Object.fromEntries(rows.filter((r) => r.name.trim() && r.value.trim())
  .map((r) => [r.name.trim(), r.value.split(';').map((v) => v.trim()).filter(Boolean)]));

function EditForm({ base, live, policies }: { base: Base; live: LiveDetails; policies: Policies | null }) {
  const { busy, error, send } = useChange(base);
  const [title, setTitle] = useState(live.title ?? '');
  const [description, setDescription] = useState(live.description ?? '');
  const [price, setPrice] = useState(live.price == null ? '' : live.price.toFixed(2));
  const [quantity, setQuantity] = useState(String(live.quantity));
  const [categoryId, setCategoryId] = useState(live.categoryId ?? '');
  const [photos, setPhotos] = useState(live.imageUrls);
  const [rows, setRows] = useState(() => toRows(live.itemSpecifics));
  const [policy, setPolicy] = useState<Pick<LiveFields, 'shippingPolicyId' | 'returnPolicyId' | 'paymentPolicyId'>>({});
  const [confirmLow, setConfirmLow] = useState(false);

  // Only what was changed is sent; the rest of the listing is left alone.
  const fields: LiveFields = {};
  if (title.trim() !== (live.title ?? '')) fields.title = title.trim();
  if (description !== (live.description ?? '')) fields.description = description;
  if (price && Number(price) !== live.price) fields.price = Number(price);
  if (quantity !== '' && Number(quantity) !== live.quantity) fields.quantity = Number(quantity);
  if (categoryId && categoryId !== live.categoryId) fields.categoryId = categoryId;
  if (JSON.stringify(photos) !== JSON.stringify(live.imageUrls)) fields.imageUrls = photos;
  if (JSON.stringify(rows) !== JSON.stringify(toRows(live.itemSpecifics))) fields.itemSpecifics = toSpecifics(rows);
  for (const [key, now] of [['shippingPolicyId', live.shippingPolicyId], ['returnPolicyId', live.returnPolicyId], ['paymentPolicyId', live.paymentPolicyId]] as const)
    if (policy[key] && policy[key] !== now) fields[key] = policy[key];
  const changed = Object.keys(fields);
  const low = fields.price != null && live.price != null && fields.price < live.price * 0.7;

  function submit(event: FormEvent) {
    event.preventDefault();
    void send({ itemIds: [live.itemId], action: 'edit', fields, confirmLow });
  }
  return (
    <form className="space-y-5" onSubmit={submit}>
      <label className="block text-sm font-medium">Title <span className="font-normal text-slate-500">{title.length}/80</span>
        <input className={field} value={title} required maxLength={80} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-sm font-medium">Price ({live.currency})
          <input className={field} type="number" min="0.01" step="0.01" required value={price} onChange={(e) => { setPrice(e.target.value); setConfirmLow(false); }} />
        </label>
        <label className="block text-sm font-medium">Quantity
          <input className={field} type="number" min="0" step="1" required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </label>
        <label className="block text-sm font-medium">eBay category number
          <input className={field} inputMode="numeric" pattern="\d{1,12}" value={categoryId} onChange={(e) => setCategoryId(e.target.value.trim())} />
        </label>
      </div>
      {fields.quantity != null && <p className="text-xs text-slate-500">This changes the quantity in this store only. Stock counted in Omni stays the same, and the next sale of this part can set it again.</p>}
      {low && (
        <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <input type="checkbox" className="mt-1" checked={confirmLow} onChange={(e) => setConfirmLow(e.target.checked)} />
          This is more than 30% below the current {fmtMoney(live.price, live.currency)}. Send it anyway.
        </label>
      )}
      <PhotoOrder urls={photos} onChange={setPhotos} />
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Item specifics</legend>
        <p className="text-xs text-slate-500">Separate several values with a semicolon.</p>
        {rows.map((r, i) => (
          <div key={i} className="flex gap-2">
            <input aria-label={`Specific ${i + 1} name`} className={field} value={r.name} maxLength={65} onChange={(e) => setRows(rows.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} />
            <input aria-label={`Specific ${i + 1} value`} className={field} value={r.value} onChange={(e) => setRows(rows.map((x, n) => (n === i ? { ...x, value: e.target.value } : x)))} />
            <button type="button" className={`${btn} mt-1`} aria-label={`Remove ${r.name || 'specific'}`} onClick={() => setRows(rows.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
        <button type="button" className={btn} onClick={() => setRows([...rows, { name: '', value: '' }])}><Plus className="h-4 w-4" /> Add specific</button>
      </fieldset>
      {policies && <div className="space-y-1"><p className="text-sm font-medium">Policies</p><PolicySelects policies={policies} value={policy} onChange={setPolicy} keep="Keep the current one" /></div>}
      <label className="block text-sm font-medium">Description (HTML)
        <textarea className={`${field} font-mono`} rows={8} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <p className="text-xs text-slate-500">
        {live.fitmentCount ? `${live.fitmentCount.toLocaleString()} compatible vehicles stay as they are.` : 'This listing has no compatible vehicles.'} {live.sold > 0 && 'This listing has sales, so eBay may refuse a new title.'}
      </p>
      <Notice error={error} />
      <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950">
        <PrimaryButton type="submit" disabled={busy || !changed.length || (low && !confirmLow)}>{busy ? 'Sending…' : 'Save to eBay'}</PrimaryButton>
        <button type="button" className={btn} onClick={base.onClose}>Cancel</button>
        <span className="text-xs text-slate-500">{changed.length ? `${changed.length} field${changed.length === 1 ? '' : 's'} changed` : 'No changes yet'}</span>
      </div>
    </form>
  );
}

/** Full edit of one listing, starting from what eBay shows now. */
export function LiveEditPanel({ itemId, title, ...base }: Base & { itemId: string; title: string }) {
  const { org, store } = base;
  const live = useLoad((signal) => storeListApi.liveDetails(org, store.storeId, itemId, signal), [org, store.storeId, itemId]);
  const policies = useLoad((signal) => storeListApi.policies(org, store.storeId, signal), [org, store.storeId]);
  return (
    <Drawer wide title={title} subtitle={`${store.storeName} · item ${itemId}`} onClose={base.onClose}>
      <Notice error={live.error} />
      {live.loading && <p role="status" className="text-sm">Reading the listing from eBay…</p>}
      {live.data && (live.data.active
        ? <EditForm base={base} live={live.data} policies={policies.data} />
        : <p className="text-sm">This listing has ended on eBay. Use Relist to put it back.</p>)}
    </Drawer>
  );
}

export type BulkAction = 'price' | 'quantity' | 'policies' | 'photos' | 'end' | 'relist';
export type Chosen = { itemId: string; sku: string | null; title: string; imageUrl: string | null; price: string | null; currency: string };

const HEADING: Record<BulkAction, string> = {
  price: 'Change the price of', quantity: 'Change the quantity of', policies: 'Change the policies of', photos: 'Change the photos of', end: 'End', relist: 'Relist',
};

function PriceForm({ items, onSend, busy }: { items: Chosen[]; busy: boolean; onSend: (c: Omit<LiveChangeRequest, 'itemIds'>) => void }) {
  const [mode, setMode] = useState<'set' | 'percent' | 'amount'>('percent');
  const [value, setValue] = useState('');
  const [confirmLow, setConfirmLow] = useState(false);
  const n = Number(value);
  const next = (now: number) => (mode === 'set' ? n : mode === 'percent' ? now * (1 + n / 100) : now + n);
  const known = items.filter((i) => i.price != null);
  const low = value !== '' && known.some((i) => next(Number(i.price)) < Number(i.price) * 0.7);
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSend({ action: 'price', mode, value: n, confirmLow }); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium">How
          <select className={field} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="percent">Up or down by a percentage</option>
            <option value="amount">Up or down by an amount</option>
            <option value="set">Set one price for all</option>
          </select>
        </label>
        <label className="block text-sm font-medium">{mode === 'percent' ? 'Percent (−10 = 10% lower)' : mode === 'amount' ? 'Amount (−5 = 5 lower)' : 'New price'}
          <input className={field} type="number" step="0.01" required min={mode === 'set' ? 0.01 : undefined} value={value} onChange={(e) => { setValue(e.target.value); setConfirmLow(false); }} />
        </label>
      </div>
      {value !== '' && known.length > 0 && (
        <ul className="space-y-1 text-sm tabular-nums">
          {known.slice(0, 5).map((i) => <li key={i.itemId}>{i.sku ?? i.itemId}: {fmtMoney(i.price, i.currency)} → <strong>{fmtMoney(next(Number(i.price)), i.currency)}</strong></li>)}
          {items.length > 5 && <li className="text-slate-500">and {items.length - 5} more</li>}
        </ul>
      )}
      <p className="text-xs text-slate-500">Percentages and amounts start from the price eBay shows when the change is made. For parts in this store's list, the new price also becomes the store's own price. eBay can refuse a price rise while a listing is in a sale.</p>
      {low && (
        <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <input type="checkbox" className="mt-1" checked={confirmLow} onChange={(e) => setConfirmLow(e.target.checked)} /> Some prices drop by more than 30%. Send them anyway.
        </label>
      )}
      <PrimaryButton type="submit" disabled={busy || value === '' || (low && !confirmLow) || (mode !== 'set' && n === 0)}>{busy ? 'Sending…' : `Change ${listings(items.length)} on eBay`}</PrimaryButton>
    </form>
  );
}

function PhotosForm({ items, setup, busy, onSend }: { items: Chosen[]; setup: PhotoSetup; busy: boolean; onSend: (c: Omit<LiveChangeRequest, 'itemIds'>) => void }) {
  const [choice, setChoice] = useState('default');
  const def = setup.templates.find((t) => t.id === setup.defaultTemplateId);
  const template = choice === 'default' ? def : setup.templates.find((t) => t.id === choice);
  const nothing = choice !== 'undo' && !template && !setup.closingImages.length;
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSend(choice === 'undo' ? { action: 'restore_photos' } : { action: 'photos', template: choice }); }}>
      <label className="block text-sm font-medium">What to do
        <select className={field} value={choice} onChange={(e) => setChoice(e.target.value)}>
          <option value="default">Use the store's default template{def ? ` (${def.name})` : ' (none chosen)'}</option>
          {setup.templates.map((t) => <option key={t.id} value={t.id}>Use “{t.name}”</option>)}
          <option value="none">No template, closing photos only</option>
          <option value="undo">Undo: put back the photos from before the template</option>
        </select>
      </label>
      {choice !== 'undo' && (
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {template ? `“${template.name}” goes on photo ${template.positions.join(', ')}.` : 'No template is put on the photos.'}{' '}
          {setup.closingImages.length ? `${setup.closingImages.length} closing photo${setup.closingImages.length === 1 ? ' is' : 's are'} added at the end.` : 'This store has no closing photos.'}
        </p>
      )}
      <p className="text-xs text-slate-500">The photos on eBay now are kept, so this can be undone and a template is never put on twice.</p>
      {nothing && <p className="text-sm text-amber-700 dark:text-amber-300">There is nothing to apply. Set up a template or closing photos in Photo templates first.</p>}
      <PrimaryButton type="submit" disabled={busy || nothing}>{busy ? 'Sending…' : `Change ${listings(items.length)} on eBay`}</PrimaryButton>
    </form>
  );
}

/** One change for all chosen listings. */
export function LiveBulkPanel({ action, items, ...base }: Base & { action: BulkAction; items: Chosen[] }) {
  const { org, store } = base;
  const { busy, error, send } = useChange(base);
  const policies = useLoad((signal) => (action === 'policies' ? storeListApi.policies(org, store.storeId, signal) : Promise.resolve(null)), [action, org, store.storeId]);
  const photos = useLoad((signal) => (action === 'photos' ? storeListApi.photoSetup(org, store.storeId, signal) : Promise.resolve(null)), [action, org, store.storeId]);
  const [policy, setPolicy] = useState<Pick<LiveFields, 'shippingPolicyId' | 'returnPolicyId' | 'paymentPolicyId'>>({});
  const [quantity, setQuantity] = useState('');
  const go = (change: Omit<LiveChangeRequest, 'itemIds'>) => void send({ itemIds: items.map((i) => i.itemId), ...change });
  return (
    <Drawer title={`${HEADING[action]} ${listings(items.length)}`} subtitle={store.storeName} onClose={base.onClose}>
      <div className="space-y-4">
        <ul className="max-h-48 space-y-2 overflow-y-auto rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          {items.slice(0, 50).map((i) => <li key={i.itemId} className="flex items-center gap-3 text-sm"><Thumb src={i.imageUrl} alt="" /><span className="min-w-0"><span className="block truncate">{i.title}</span><span className="text-xs text-slate-500">{i.sku ?? 'No SKU'} · {i.itemId}</span></span></li>)}
          {items.length > 50 && <li className="text-xs text-slate-500">and {items.length - 50} more</li>}
        </ul>
        {action === 'price' && <PriceForm items={items} busy={busy} onSend={go} />}
        {action === 'quantity' && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go({ action: 'quantity', value: Number(quantity) }); }}>
            <label className="block text-sm font-medium">New quantity for each<input className={field} type="number" min="0" step="1" required value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>
            <p className="text-xs text-slate-500">This changes the quantity in this store only. Stock counted in Omni stays the same. A quantity above the real stock can oversell, because stock is shared between stores. eBay may refuse 0; end the listing instead.</p>
            <PrimaryButton type="submit" disabled={busy || quantity === ''}>{busy ? 'Sending…' : `Change ${listings(items.length)} on eBay`}</PrimaryButton>
          </form>
        )}
        {action === 'policies' && policies.data && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go({ action: 'policies', fields: policy }); }}>
            <PolicySelects policies={policies.data} value={policy} onChange={setPolicy} keep="Leave as it is" />
            <PrimaryButton type="submit" disabled={busy || !Object.values(policy).some(Boolean)}>{busy ? 'Sending…' : `Change ${listings(items.length)} on eBay`}</PrimaryButton>
          </form>
        )}
        {action === 'photos' && photos.data && <PhotosForm items={items} setup={photos.data} busy={busy} onSend={go} />}
        {action === 'end' && (
          <>
            <p className="text-sm">Buyers will no longer see {items.length === 1 ? 'this listing' : 'these listings'}. The parts stay in the catalogue and in other stores. An ended listing can be relisted, but it gets a new item number and loses its watchers.</p>
            <button type="button" className={`${btn} !border-red-300 !text-red-700 dark:!border-red-800 dark:!text-red-300`} disabled={busy} onClick={() => go({ action: 'end' })}>{busy ? 'Ending…' : `End ${listings(items.length)}`}</button>
          </>
        )}
        {action === 'relist' && (
          <>
            <p className="text-sm">Each listing goes back on eBay as it was, with a new item number. Sold-out parts and SKUs already live in this store are left out.</p>
            <PrimaryButton disabled={busy} onClick={() => go({ action: 'relist' })}>{busy ? 'Relisting…' : `Relist ${listings(items.length)}`}</PrimaryButton>
          </>
        )}
        <Notice error={error || policies.error || photos.error} />
      </div>
    </Drawer>
  );
}
