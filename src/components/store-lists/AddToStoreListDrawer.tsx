import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Drawer, Empty, Notice, PrimaryButton, btn, useLoad } from '../stock/stockUi';
import { marketplace, storeListApi, type AddResult, type StoreListPick } from './storeListApi';

const parts = (n: number) => `${n.toLocaleString()} part${n === 1 ? '' : 's'}`;

function Result({ result }: { result: AddResult }) {
  return (
    <li className="space-y-1 rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900">
      <p className="font-medium">{result.storeName}: {parts(result.added)} added</p>
      {result.alreadyInList > 0 && <p className="text-slate-500">{parts(result.alreadyInList)} already in this list.</p>}
      {result.samePartCount > 0 && (
        <div className="text-slate-500">
          <p>{parts(result.samePartCount)} skipped: this store already lists the same part number.</p>
          <ul className="mt-1 max-h-32 list-inside list-disc overflow-y-auto text-xs">
            {result.samePart.map((p) => <li key={`${p.sku}${p.sameAs}`}>{p.sku} is the same part as {p.sameAs ?? 'one already listed'}</li>)}
            {result.samePartCount > result.samePart.length && <li>and {result.samePartCount - result.samePart.length} more</li>}
          </ul>
        </div>
      )}
      {result.notFound > 0 && <p className="text-slate-500">{parts(result.notFound)} skipped because the catalogue has no matching product.</p>}
      {result.blockedCount > 0 && (
        <div className="text-amber-700 dark:text-amber-300">
          <p>{parts(result.blockedCount)} can't be sold on eBay yet:</p>
          <ul className="mt-1 max-h-40 list-inside list-disc overflow-y-auto text-xs">
            {result.blocked.map((b) => <li key={`${b.sku}${b.reason}`}>{b.sku}: {b.reason}</li>)}
            {result.blockedCount > result.blocked.length && <li>and {result.blockedCount - result.blocked.length} more</li>}
          </ul>
        </div>
      )}
    </li>
  );
}

/** Adds chosen parts to the lists of one or more stores. */
export default function AddToStoreListDrawer({ org, pick, onClose, onDone }: {
  org: string;
  pick: StoreListPick;
  onClose: () => void;
  onDone: () => void;
}) {
  const { data, error: loadError, loading } = useLoad((signal) => storeListApi.stores(org, signal), [org]);
  const stores = data?.filter((s) => s.canEdit) ?? [];
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState<AddResult[]>([]);
  const [done, setDone] = useState(false);
  const count = pick.kind === 'filter' ? pick.total : pick.ids.length;
  const selected = stores.length === 1 ? stores : stores.filter((s) => chosen.has(s.storeId));

  function toggle(id: string) {
    setChosen((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected.length) return setError('Choose at least one store.');
    setBusy(true);
    setError('');
    const out: AddResult[] = [];
    try {
      for (const store of selected) {
        out.push(await storeListApi.add(org, store.storeId, pick));
        setResults([...out]);
      }
      setDone(true);
    } catch (err) {
      setError(`${selected[out.length]?.storeName ?? 'Store'}: ${(err as Error).message}`);
    } finally {
      setBusy(false);
      if (out.length) onDone();
    }
  }

  return (
    <Drawer title="Add to store list" subtitle={pick.kind === 'filter' ? `All ${parts(count)} that match` : `${parts(count)} chosen`} onClose={onClose}>
      {results.length > 0 && <ul className="mb-4 space-y-2">{results.map((r) => <Result key={r.storeName} result={r} />)}</ul>}
      {done ? (
        <div className="flex gap-2">
          <Link className={btn} to={`/auto-parts/store-lists?store=${selected[0].storeId}`}>Open {selected[0].storeName}</Link>
          <button type="button" className={btn} onClick={onClose}>Keep picking</button>
        </div>
      ) : loading ? <p role="status" className="text-sm">Loading your stores…</p> : !stores.length && !loadError ? (
        <Empty title="No stores for you yet">Ask an admin to add your team to a store in Settings → Teams.</Empty>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <fieldset className="space-y-2" disabled={busy}>
            <legend className="text-sm font-medium">{stores.length === 1 ? 'Store' : 'Which stores?'}</legend>
            {stores.map((s) => (
              <label key={s.storeId} className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-800 dark:bg-slate-900">
                <input type="checkbox" checked={stores.length === 1 || chosen.has(s.storeId)} disabled={stores.length === 1} onChange={() => toggle(s.storeId)} />
                <span className="flex-1 font-medium">{s.storeName}<span className="block text-xs font-normal text-slate-500">{marketplace(s.marketplaceId).label}</span></span>
              </label>
            ))}
          </fieldset>
          <p className="text-xs text-slate-500">Adding a part doesn't reserve it or change it. Other stores can list it too, and stock is shared. A store lists each part number once.</p>
          <Notice error={error || loadError} />
          <div className="flex gap-2">
            <PrimaryButton type="submit" disabled={busy || !selected.length}>{busy ? 'Adding…' : `Add ${parts(count)}`}</PrimaryButton>
            <button type="button" className={btn} onClick={onClose}>Cancel</button>
          </div>
        </form>
      )}
    </Drawer>
  );
}
