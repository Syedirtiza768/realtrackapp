import { useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Store as StoreIcon } from 'lucide-react';
import { fetchWithAuth } from '../../../lib/authApi';
import { messageOf, withOrg } from '../batch/batchApi';
import type { BusinessIndustrialAccount } from '../../catalog/shared/BusinessIndustrialPublishModal';
import type { StudioTarget } from './studioApi';

type Policy = { id: string; ebayPolicyId: string; name: string; policyType: 'fulfillment' | 'payment' | 'return'; marketplaceId: string };
type PolicyKey = 'fulfillmentPolicyId' | 'paymentPolicyId' | 'returnPolicyId';

const POLICY_FIELDS: Array<{ key: PolicyKey; type: Policy['policyType']; label: string; defaultKey: 'defaultFulfillmentPolicyId' | 'defaultPaymentPolicyId' | 'defaultReturnPolicyId' }> = [
  { key: 'fulfillmentPolicyId', type: 'fulfillment', label: 'Shipping policy', defaultKey: 'defaultFulfillmentPolicyId' },
  { key: 'paymentPolicyId', type: 'payment', label: 'Payment policy', defaultKey: 'defaultPaymentPolicyId' },
  { key: 'returnPolicyId', type: 'return', label: 'Return policy', defaultKey: 'defaultReturnPolicyId' },
];

const isActive = (a: BusinessIndustrialAccount) => (a.status || a.connectionStatus || '').toLowerCase() === 'active';
export const targetKey = (t: { ebayAccountId: string; marketplaceId?: string | null }) => `${t.ebayAccountId}:${t.marketplaceId ?? ''}`;

export type TargetOption = {
  key: string;
  account: BusinessIndustrialAccount;
  marketplaceId: string;
  primary: boolean;
  active: boolean;
  defaults: Partial<Record<PolicyKey, string | null>>;
  location: string | null;
};

/** Every store × enabled marketplace the user can publish to. */
export function targetOptions(accounts: BusinessIndustrialAccount[]): TargetOption[] {
  return accounts.flatMap((account) => {
    const mps = account.marketplaces?.length
      ? account.marketplaces
      : account.marketplaceId ? [{ marketplaceId: account.marketplaceId }] : [];
    return mps
      .slice()
      .sort((a, b) => Number(b.marketplaceId === account.marketplaceId) - Number(a.marketplaceId === account.marketplaceId) || a.marketplaceId.localeCompare(b.marketplaceId))
      .map((mp) => ({
        key: targetKey({ ebayAccountId: account.id, marketplaceId: mp.marketplaceId }),
        account,
        marketplaceId: mp.marketplaceId,
        primary: mp.marketplaceId === account.marketplaceId,
        active: isActive(account),
        defaults: {
          fulfillmentPolicyId: 'defaultFulfillmentPolicyId' in mp ? mp.defaultFulfillmentPolicyId : null,
          paymentPolicyId: 'defaultPaymentPolicyId' in mp ? mp.defaultPaymentPolicyId : null,
          returnPolicyId: 'defaultReturnPolicyId' in mp ? mp.defaultReturnPolicyId : null,
        },
        location: 'defaultInventoryLocationKey' in mp ? mp.defaultInventoryLocationKey ?? null : null,
      }));
  });
}

/**
 * Publish Studio step 1: pick one or more store + marketplace targets and,
 * for each, the shipping, payment and return policy. "Store default" sends
 * nothing, so a per-listing store override still applies.
 */
export default function StudioTargetPicker({ accounts, value, onChange, org, canSyncPolicies }: {
  accounts: BusinessIndustrialAccount[];
  value: StudioTarget[];
  onChange: (next: StudioTarget[]) => void;
  org?: string | null;
  canSyncPolicies: boolean;
}) {
  const options = useMemo(() => targetOptions(accounts), [accounts]);
  const usable = options.filter((o) => o.active);
  const chosen = new Map(value.map((t) => [targetKey(t), t]));
  const [policies, setPolicies] = useState<Record<string, Policy[]>>({});
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [syncing, setSyncing] = useState('');
  const [error, setError] = useState('');

  const chosenKeys = value.map(targetKey).join('|');
  useEffect(() => {
    const missing = options.filter((o) => chosen.has(o.key) && !policies[o.key] && !loading.has(o.key));
    if (!missing.length) return;
    setLoading((s) => new Set([...s, ...missing.map((o) => o.key)]));
    for (const o of missing) void loadPolicies(o);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKeys, options]);

  async function loadPolicies(o: TargetOption) {
    try {
      const r = await fetchWithAuth<{ policies?: Policy[] }>(
        withOrg(`/api/fashion/ebay/accounts/${encodeURIComponent(o.account.id)}/policies?marketplaceId=${encodeURIComponent(o.marketplaceId)}`, org),
      );
      setPolicies((p) => ({ ...p, [o.key]: r.policies ?? [] }));
    } catch (e) {
      setError(`Could not load the policies of ${o.account.storeName} (${o.marketplaceId}): ${messageOf(e)}`);
      setPolicies((p) => ({ ...p, [o.key]: [] }));
    } finally {
      setLoading((s) => { const n = new Set(s); n.delete(o.key); return n; });
    }
  }

  async function sync(o: TargetOption) {
    setSyncing(o.account.id); setError('');
    try {
      await fetchWithAuth(withOrg(`/api/fashion/ebay/accounts/${encodeURIComponent(o.account.id)}/policies/sync`, org), { method: 'POST' });
      setPolicies((p) => Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith(`${o.account.id}:`))));
      for (const other of options.filter((x) => x.account.id === o.account.id && chosen.has(x.key))) await loadPolicies(other);
    } catch (e) { setError(messageOf(e)); } finally { setSyncing(''); }
  }

  const toggle = (o: TargetOption) => {
    if (chosen.has(o.key)) onChange(value.filter((t) => targetKey(t) !== o.key));
    else onChange([...value, { ebayAccountId: o.account.id, marketplaceId: o.marketplaceId }]);
  };
  const setPolicy = (o: TargetOption, key: PolicyKey, id: string) =>
    onChange(value.map((t) => (targetKey(t) === o.key ? { ...t, [key]: id || undefined } : t)));
  const allChosen = usable.length > 0 && usable.every((o) => chosen.has(o.key));
  const primaries = usable.filter((o) => o.primary);

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button type="button" className="rounded-full px-3 py-1 ring-1 ring-slate-300 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800" onClick={() => onChange(allChosen ? [] : usable.map((o) => chosen.get(o.key) ?? { ebayAccountId: o.account.id, marketplaceId: o.marketplaceId }))} disabled={!usable.length}>
          {allChosen ? 'Clear all' : `Select all stores and marketplaces (${usable.length})`}
        </button>
        {primaries.length !== usable.length ? (
          <button type="button" className="rounded-full px-3 py-1 ring-1 ring-slate-300 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800" onClick={() => onChange(primaries.map((o) => chosen.get(o.key) ?? { ebayAccountId: o.account.id, marketplaceId: o.marketplaceId }))}>
            Every store, home marketplace only ({primaries.length})
          </button>
        ) : null}
        <span className="text-xs text-slate-500">{value.length} chosen. Stores run one after another; each listing gets one Claude check, which every store reuses.</span>
      </div>
      {error ? <p role="alert" className="rounded-lg bg-red-50 p-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p> : null}
      {!options.length ? <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">No Fashion eBay stores are available to your account. Connect one in <a href="/fashion/stores" className="underline">Fashion Stores</a>.</p> : null}
      {options.map((o) => {
        const t = chosen.get(o.key);
        const list = policies[o.key];
        return (
          <div key={o.key} className={`rounded-xl border p-3 ${t ? 'border-pink-400 bg-pink-50/60 dark:border-pink-700 dark:bg-pink-950/20' : 'border-slate-200 dark:border-slate-700'} ${o.active ? '' : 'opacity-60'}`}>
            <label className={`flex items-center gap-3 ${o.active ? 'cursor-pointer' : 'cursor-not-allowed'}`}>
              <input type="checkbox" className="h-4 w-4 accent-pink-600" checked={!!t} disabled={!o.active} onChange={() => toggle(o)} />
              <StoreIcon size={17} className="shrink-0 text-pink-600" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{o.account.storeName || o.account.accountName || 'Fashion eBay store'}</span>
                <span className="block text-xs text-slate-500">{o.marketplaceId}{o.primary ? ' · home marketplace' : ''}{o.location ? ` · location ${o.location}` : ''}</span>
              </span>
              <span className={`text-xs ${o.active ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>{o.active ? 'Active' : 'Needs reconnect'}</span>
            </label>
            {t ? (
              <div className="mt-3 grid gap-3 border-t border-pink-100 pt-3 sm:grid-cols-3 dark:border-pink-900/50">
                {!list ? (
                  <p className="text-xs text-slate-500 sm:col-span-3"><Loader2 size={14} className="mr-1 inline animate-spin" />Loading this store’s policies…</p>
                ) : (
                  POLICY_FIELDS.map((f) => {
                    const opts = list.filter((p) => p.policyType === f.type);
                    const def = opts.find((p) => p.ebayPolicyId === o.defaults[f.key]);
                    return (
                      <label key={f.key} className="grid gap-1 text-xs text-slate-500">{f.label}
                        <select className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" value={t[f.key] ?? ''} onChange={(e) => setPolicy(o, f.key, e.target.value)}>
                          <option value="">Store default{def ? `: ${def.name}` : o.defaults[f.key] ? ` (${o.defaults[f.key]})` : ' (not set)'}</option>
                          {opts.map((p) => <option key={p.ebayPolicyId} value={p.ebayPolicyId}>{p.name}</option>)}
                        </select>
                      </label>
                    );
                  })
                )}
                {list && !list.length ? <p className="text-xs text-amber-700 sm:col-span-3 dark:text-amber-300">No synced policies for {o.marketplaceId}. The store defaults are used.</p> : null}
                {canSyncPolicies && list ? (
                  <button type="button" className="inline-flex items-center gap-1 justify-self-start text-xs text-pink-700 underline disabled:opacity-50 sm:col-span-3 dark:text-pink-300" disabled={syncing === o.account.id} onClick={() => void sync(o)}>
                    <RefreshCw size={12} className={syncing === o.account.id ? 'animate-spin' : ''} /> Sync this store’s policies from eBay
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
