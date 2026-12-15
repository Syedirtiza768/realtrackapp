import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Drawer, Notice, PrimaryButton, btn, field } from '../stock/stockUi';
import { virtualStoreApi, type Availability } from './virtualStoreApi';

/** Picks units of one PIM product into the signed-in user's virtual store. */
export default function AddToStoreDrawer({ org, product, availability, onClose, onDone }: {
  org: string;
  product: { id: string; title: string; sku: string | null };
  availability: Availability | undefined;
  onClose: () => void;
  onDone: () => void;
}) {
  const free = availability?.available ?? 0;
  const [qty, setQty] = useState(free > 0 ? '1' : '0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const n = Number(qty);
    if (!Number.isInteger(n) || n < 1 || n > free) {
      setError(`Enter a whole number from 1 to ${free}.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const out = await virtualStoreApi.claim(org, [{ catalogProductId: product.id, qty: n }]);
      const result = out.results[0];
      if (!result?.ok) throw new Error(result?.error ?? 'Could not add to your store');
      setDone(true);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <Drawer title="Add to my store" subtitle={[product.sku, product.title].filter(Boolean).join(' · ')} onClose={onClose}>
    {done ? <div className="space-y-3">
      <Notice message={`${qty} unit${qty === '1' ? '' : 's'} added to your store.`} />
      <div className="flex gap-2">
        <Link className={btn} to={{ pathname: '/auto-parts/my-store', search: new URLSearchParams({ organizationId: org }).toString() }}>Open My Store</Link>
        <button type="button" className={btn} onClick={onClose}>Keep picking</button>
      </div>
    </div> : <form className="space-y-4" onSubmit={submit}>
      <dl className="grid grid-cols-3 gap-3 text-sm">
        <div><dt className="text-slate-500">In PIM</dt><dd className="text-lg font-semibold">{availability?.quantity ?? '—'}</dd></div>
        <div><dt className="text-slate-500">Held in stores</dt><dd className="text-lg font-semibold">{availability?.held ?? '—'}</dd></div>
        <div><dt className="text-slate-500">Free</dt><dd className="text-lg font-semibold">{free}</dd></div>
      </dl>
      {!!availability?.holders.length && <div className="text-sm">
        <p className="font-medium">Held by</p>
        <ul className="mt-1 list-inside list-disc text-slate-600 dark:text-slate-300">
          {availability.holders.map((h) => <li key={h.userId}>{h.name}: {h.qty}</li>)}
        </ul>
      </div>}
      {free > 0 ? <label className="block text-sm font-medium">Units to add
        <input className={field} type="number" min={1} max={free} step={1} value={qty}
          onChange={(e) => setQty(e.target.value)} autoFocus />
      </label> : <p className="text-sm text-slate-600 dark:text-slate-300">Every unit of this part is already in someone's store.</p>}
      <p className="text-xs text-slate-500">Units you hold are yours to list on your assigned eBay stores. Unlisted units go back to PIM after 14 days.</p>
      <Notice error={error} />
      <div className="flex gap-2">
        <PrimaryButton type="submit" disabled={busy || free < 1}>{busy ? 'Adding…' : 'Add to my store'}</PrimaryButton>
        <button type="button" className={btn} onClick={onClose}>Cancel</button>
      </div>
    </form>}
  </Drawer>;
}
