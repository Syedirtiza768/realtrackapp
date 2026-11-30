import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, RefreshCw, X } from 'lucide-react';
import { fetchWithAuth } from '../../../lib/authApi';
import { messageOf, withOrg } from '../batch/batchApi';
import type { BusinessIndustrialAccount } from '../../catalog/shared/BusinessIndustrialPublishModal';
import { studioApi, type StudioLocation, type StudioTarget } from './studioApi';

type Policy = { id: string; ebayPolicyId: string; name: string; policyType: 'fulfillment' | 'payment' | 'return'; marketplaceId: string };
type ChoiceKey = 'fulfillmentPolicyId' | 'paymentPolicyId' | 'returnPolicyId' | 'merchantLocationKey';

const POLICY_FIELDS: Array<{ key: Exclude<ChoiceKey, 'merchantLocationKey'>; type: Policy['policyType']; label: string }> = [
  { key: 'fulfillmentPolicyId', type: 'fulfillment', label: 'Shipping' },
  { key: 'paymentPolicyId', type: 'payment', label: 'Payment' },
  { key: 'returnPolicyId', type: 'return', label: 'Return' },
];

/** eBay Motors is a parts-only marketplace; Fashion never lists there. */
const NOT_FOR_FASHION = new Set(['EBAY_MOTORS_US']);
const isActive = (a: BusinessIndustrialAccount) => (a.status || a.connectionStatus || '').toLowerCase() === 'active';
export const targetKey = (t: { ebayAccountId: string; marketplaceId?: string | null }) => `${t.ebayAccountId}:${t.marketplaceId ?? ''}`;

export type TargetOption = {
  key: string;
  account: BusinessIndustrialAccount;
  storeName: string;
  marketplaceId: string;
  primary: boolean;
  defaults: Partial<Record<ChoiceKey, string | null>>;
};

/** Active stores × enabled marketplaces (Fashion ones only). Reconnect-needed stores are left out. */
export function targetOptions(accounts: BusinessIndustrialAccount[]): TargetOption[] {
  return accounts.filter(isActive).flatMap((account) => {
    const mps = account.marketplaces?.length
      ? account.marketplaces
      : account.marketplaceId ? [{ marketplaceId: account.marketplaceId }] : [];
    return mps
      .filter((mp) => !NOT_FOR_FASHION.has(mp.marketplaceId))
      .slice()
      .sort((a, b) => Number(b.marketplaceId === account.marketplaceId) - Number(a.marketplaceId === account.marketplaceId) || a.marketplaceId.localeCompare(b.marketplaceId))
      .map((mp) => ({
        key: targetKey({ ebayAccountId: account.id, marketplaceId: mp.marketplaceId }),
        account,
        storeName: account.storeName || account.accountName || 'Fashion eBay store',
        marketplaceId: mp.marketplaceId,
        primary: mp.marketplaceId === account.marketplaceId,
        defaults: {
          fulfillmentPolicyId: 'defaultFulfillmentPolicyId' in mp ? mp.defaultFulfillmentPolicyId : null,
          paymentPolicyId: 'defaultPaymentPolicyId' in mp ? mp.defaultPaymentPolicyId : null,
          returnPolicyId: 'defaultReturnPolicyId' in mp ? mp.defaultReturnPolicyId : null,
          merchantLocationKey: 'defaultInventoryLocationKey' in mp ? mp.defaultInventoryLocationKey : null,
        },
      }));
  });
}

const shortMp = (mp: string) => mp.replace(/^EBAY_/, '');
const selectCls = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100';

/**
 * Publish Studio step 1: one dropdown to pick active store + marketplace
 * targets, then one compact row per target with Shipping, Payment, Return
 * and Location. "Store default" sends nothing, so a per-listing store
 * override still applies.
 */
export default function StudioTargetPicker({ accounts, value, onChange, org, canSyncPolicies }: {
  accounts: BusinessIndustrialAccount[];
  value: StudioTarget[];
  onChange: (next: StudioTarget[]) => void;
  org?: string | null;
  canSyncPolicies: boolean;
}) {
  const options = useMemo(() => targetOptions(accounts), [accounts]);
  const byKey = useMemo(() => new Map(options.map((o) => [o.key, o])), [options]);
  const chosen = new Map(value.map((t) => [targetKey(t), t]));
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const [policies, setPolicies] = useState<Record<string, Policy[]>>({});
  const [locations, setLocations] = useState<StudioLocation[] | 'error' | null>(null);
  const requested = useRef(new Set<string>());
  const [syncing, setSyncing] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);

  // Load policies (per store + marketplace) and locations (per store) for chosen targets only.
  const chosenKeys = value.map(targetKey).join('|');
  useEffect(() => {
    for (const t of value) {
      const o = byKey.get(targetKey(t));
      if (!o) continue;
      if (!requested.current.has(`p:${o.key}`)) { requested.current.add(`p:${o.key}`); void loadPolicies(o); }
      if (!requested.current.has('locations')) { requested.current.add('locations'); void loadLocations(); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKeys, byKey]);

  async function loadPolicies(o: TargetOption) {
    try {
      const r = await fetchWithAuth<{ policies?: Policy[] }>(
        withOrg(`/api/fashion/ebay/accounts/${encodeURIComponent(o.account.id)}/policies?marketplaceId=${encodeURIComponent(o.marketplaceId)}`, org),
      );
      setPolicies((p) => ({ ...p, [o.key]: r.policies ?? [] }));
    } catch (e) {
      setError(`Could not load the policies of ${o.storeName} (${o.marketplaceId}): ${messageOf(e)}`);
      setPolicies((p) => ({ ...p, [o.key]: [] }));
    }
  }

  async function loadLocations() {
    try {
      const r = await studioApi.locations(org);
      setLocations(r.locations);
    } catch {
      setLocations('error');
    }
  }

  async function sync(o: TargetOption) {
    setSyncing(o.account.id); setError('');
    try {
      await fetchWithAuth(withOrg(`/api/fashion/ebay/accounts/${encodeURIComponent(o.account.id)}/policies/sync`, org), { method: 'POST' });
      for (const other of options.filter((x) => x.account.id === o.account.id && chosen.has(x.key))) await loadPolicies(other);
      await loadLocations();
    } catch (e) { setError(messageOf(e)); } finally { setSyncing(''); }
  }

  const add = (o: TargetOption) => ({ ebayAccountId: o.account.id, marketplaceId: o.marketplaceId });
  const toggle = (o: TargetOption) =>
    onChange(chosen.has(o.key) ? value.filter((t) => targetKey(t) !== o.key) : [...value, add(o)]);
  const set = (key: string, field: ChoiceKey, v: string) =>
    onChange(value.map((t) => (targetKey(t) === key ? { ...t, [field]: v || undefined } : t)));
  const allChosen = options.length > 0 && options.every((o) => chosen.has(o.key));
  const stores = [...new Map(options.map((o) => [o.account.id, o.storeName])).entries()];
  const rows = value.map((t) => byKey.get(targetKey(t))).filter((o): o is TargetOption => !!o);
  const summary = !rows.length
    ? 'Choose stores and marketplaces'
    : rows.length <= 2 ? rows.map((o) => `${o.storeName} · ${shortMp(o.marketplaceId)}`).join(', ') : `${rows.length} stores and marketplaces`;

  return (
    <div className="mt-3 space-y-3">
      <div ref={menu} className="relative max-w-xl">
        <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm dark:border-slate-700 dark:bg-slate-950">
          <span className="truncate">{summary}</span>
          <ChevronDown size={16} className="shrink-0 text-slate-500" />
        </button>
        {open ? (
          <div role="listbox" aria-multiselectable="true" className="absolute z-20 mt-1 max-h-80 w-full overflow-y-auto rounded-lg bg-white p-1 shadow-lg ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700">
            <div className="flex gap-2 border-b border-slate-100 p-1 text-xs dark:border-slate-800">
              <button type="button" className="rounded px-2 py-1 text-pink-700 hover:bg-pink-50 dark:text-pink-300 dark:hover:bg-pink-950/30" onClick={() => onChange(allChosen ? [] : options.map((o) => chosen.get(o.key) ?? add(o)))}>{allChosen ? 'Clear all' : `Select all (${options.length})`}</button>
              <button type="button" className="rounded px-2 py-1 text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800" onClick={() => onChange(options.filter((o) => o.primary).map((o) => chosen.get(o.key) ?? add(o)))}>Home marketplaces only</button>
            </div>
            {!options.length ? <p className="p-2 text-sm text-slate-500">No active Fashion eBay stores.</p> : null}
            {stores.map(([id, name]) => (
              <div key={id} className="py-1">
                <p className="px-2 pt-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{name}</p>
                {options.filter((o) => o.account.id === id).map((o) => (
                  <button key={o.key} type="button" role="option" aria-selected={chosen.has(o.key)} onClick={() => toggle(o)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800">
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${chosen.has(o.key) ? 'border-pink-600 bg-pink-600 text-white' : 'border-slate-400'}`}>{chosen.has(o.key) ? <Check size={12} /> : null}</span>
                    {o.marketplaceId}{o.primary ? <span className="text-xs text-slate-500">home</span> : null}
                  </button>
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {error ? <p role="alert" className="rounded-lg bg-red-50 p-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p> : null}

      {rows.length ? (
        <div className="overflow-hidden rounded-lg ring-1 ring-slate-200 dark:ring-slate-800">
          <div className="hidden grid-cols-[minmax(9rem,1.2fr)_repeat(4,minmax(0,1fr))_2rem] gap-2 bg-slate-50 px-3 py-2 text-xs font-medium uppercase text-slate-500 lg:grid dark:bg-slate-800">
            <span>Store</span><span>Shipping</span><span>Payment</span><span>Return</span><span>Location</span><span />
          </div>
          {rows.map((o) => {
            const t = chosen.get(o.key)!;
            const list = policies[o.key];
            const locs = locations;
            const defName = (type: Policy['policyType'], id?: string | null) => list?.find((p) => p.policyType === type && p.ebayPolicyId === id)?.name ?? id ?? 'not set';
            return (
              <div key={o.key} className="grid grid-cols-2 gap-2 border-t border-slate-100 px-3 py-2 first:border-t-0 lg:grid-cols-[minmax(9rem,1.2fr)_repeat(4,minmax(0,1fr))_2rem] lg:items-center dark:border-slate-800">
                <div className="col-span-2 flex items-center justify-between gap-2 lg:col-span-1">
                  <span className="min-w-0 truncate text-sm font-medium">{o.storeName} <span className="font-normal text-slate-500">· {o.marketplaceId}</span></span>
                  {canSyncPolicies ? <button type="button" title="Sync this store's policies and locations from eBay" aria-label={`Sync ${o.storeName} policies from eBay`} className="shrink-0 text-slate-400 hover:text-pink-600 disabled:opacity-50" disabled={syncing === o.account.id} onClick={() => void sync(o)}><RefreshCw size={13} className={syncing === o.account.id ? 'animate-spin' : ''} /></button> : null}
                </div>
                {POLICY_FIELDS.map((f) => (
                  <label key={f.key} className="min-w-0 text-xs text-slate-500"><span className="lg:sr-only">{f.label}</span>
                    {!list ? <span className="flex items-center gap-1 py-1.5"><Loader2 size={13} className="animate-spin" /> Loading</span> : (
                      <select className={selectCls} aria-label={`${f.label} policy for ${o.storeName} ${o.marketplaceId}`} value={t[f.key] ?? ''} onChange={(e) => set(o.key, f.key, e.target.value)}>
                        <option value="">Default: {defName(f.type, o.defaults[f.key])}</option>
                        {list.filter((p) => p.policyType === f.type).map((p) => <option key={p.ebayPolicyId} value={p.ebayPolicyId}>{p.name}</option>)}
                      </select>
                    )}
                  </label>
                ))}
                <label className="min-w-0 text-xs text-slate-500"><span className="lg:sr-only">Location</span>
                  {locs === null ? <span className="flex items-center gap-1 py-1.5"><Loader2 size={13} className="animate-spin" /> Loading</span> : (
                    <select className={selectCls} aria-label={`Inventory location for ${o.storeName} ${o.marketplaceId}`} value={t.merchantLocationKey ?? ''} onChange={(e) => set(o.key, 'merchantLocationKey', e.target.value)}>
                      <option value="">Default: {o.defaults.merchantLocationKey ?? 'not set'}</option>
                      {locs === 'error' ? null : locs.map((l) => <option key={l.key} value={l.key}>{l.name}{l.city && !l.name.includes(l.city) ? `, ${l.city}` : ''}{l.name !== l.key ? ` (${l.key})` : ''}{l.accountIds.includes(o.account.id) ? '' : ' · added to this store'}</option>)}
                    </select>
                  )}
                  {locs === 'error' ? <span className="mt-0.5 block text-amber-700 dark:text-amber-300">eBay locations unavailable</span> : null}
                  {t.merchantLocationKey && locs !== 'error' && locs !== null && !locs.find((l) => l.key === t.merchantLocationKey)?.accountIds.includes(o.account.id)
                    ? <span className="mt-0.5 block text-sky-700 dark:text-sky-300">Copied to this store on eBay when a live run starts</span> : null}
                </label>
                <button type="button" aria-label={`Remove ${o.storeName} ${o.marketplaceId}`} className="col-span-2 justify-self-end text-slate-400 hover:text-red-600 lg:col-span-1" onClick={() => toggle(o)}><X size={15} /></button>
              </div>
            );
          })}
        </div>
      ) : null}
      {rows.length > 1 ? <p className="text-xs text-slate-500">Stores run one after another, in this order. Each listing gets one Claude check, which every store reuses.</p> : null}
    </div>
  );
}
