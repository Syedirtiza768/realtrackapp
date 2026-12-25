import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { Badge, Empty, Notice, card, useLoad } from '../stock/stockUi';
import LiveListings, { StoreActivity } from './LiveListings';
import type { Chosen } from './LivePanels';
import { LIVE_FILTERS } from './StoreFilters';
import StoreFeedback from './StoreFeedback';
import StoreHealth from './StoreHealth';
import StoreMessages from './StoreMessages';
import StoreMoney, { SellingLimitCard } from './StoreMoney';
import StoreOffers from './StoreOffers';
import StoreOrders from './StoreOrders';
import StorePromotions, { PROMOTION_TOOLS, type PromotionHandoff } from './StorePromotions';
import StoreReturns from './StoreReturns';
import { marketplace, storeListApi, type StoreListStore } from './storeListApi';
import { StoreMayProvider, WORKSPACE_LABEL, setWorkspace, storeSettingsPath, type StoreMay, type Workspace } from './storeWorkspace';

/**
 * The store workspace of Fashion and Business & Industrial: everything a team
 * does with a store after a listing is live, without opening Seller Hub. The
 * Auto Parts page (StoreListsPage) has the same views plus its parts lists.
 * Rules: docs/product/store-workspace.md
 */
export const DESK_VIEWS = [
  ['messages', 'Messages', 'buyers'],
  ['offers', 'Offers', 'view'],
  ['feedback', 'Feedback', 'buyers'],
  ['sales', 'Sales & ads', 'view'],
  ['money', 'Money', 'view'],
] as const satisfies ReadonlyArray<readonly [string, string, keyof StoreMay]>;
const VIEWS = [
  ['health', 'Health', 'view'],
  ['live', 'Live on eBay', 'view'],
  ['orders', 'Orders', 'buyers'],
  ['returns', 'Returns', 'buyers'],
  ...DESK_VIEWS,
  ['activity', 'Changes', 'view'],
] as const satisfies ReadonlyArray<readonly [string, string, keyof StoreMay]>;
type View = (typeof VIEWS)[number][0];
const FILTER_KEYS = [...LIVE_FILTERS.map((f) => f.key), 'sort'];

function StoreCard({ store, onOpen }: { store: StoreListStore; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={`${card} flex w-full flex-col items-stretch gap-3 text-left hover:border-blue-400 focus-visible:outline-2 focus-visible:outline-blue-500`}>
      <div>
        <p className="truncate font-semibold text-slate-900 dark:text-slate-100">{store.storeName}</p>
        <p className="text-xs text-slate-500">{marketplace(store.marketplaceId).label}{store.canEdit ? '' : ' · view only'}</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="green">{store.onEbay == null ? 'Counting…' : `${store.onEbay.toLocaleString()} live on eBay`}</Badge>
        {!!store.toSend && <Badge tone="amber">{store.toSend} to send</Badge>}
      </div>
    </button>
  );
}

function Workspace({ org, store, may, onChanged }: { org: string; store: StoreListStore; may: StoreMay; onChanged: () => void }) {
  const [params, setParams] = useSearchParams();
  const [handoff, setHandoff] = useState<PromotionHandoff>(null);
  const views = VIEWS.filter(([, , needs]) => may[needs]);
  const view: View = views.find(([v]) => v === params.get('view'))?.[0] ?? views[0]?.[0] ?? 'health';
  const address = params.toString();
  const filters = useMemo(() => {
    const p = new URLSearchParams(address);
    return Object.fromEntries(FILTER_KEYS.flatMap((k) => { const v = p.get(k); return v ? [[k, v]] : []; })) as Record<string, string>;
  }, [address]);
  const onFilters = (next: Record<string, string | undefined>) => setParams((cur) => {
    const p = new URLSearchParams(cur);
    for (const [k, v] of Object.entries(next)) if (v) p.set(k, v); else p.delete(k);
    return p;
  }, { replace: true });
  const open = (v: View, filters: Record<string, string> = {}) => setParams({ store: store.storeId, view: v, ...filters });
  const canSell = store.canEdit && may.listings;
  // Listings ticked in "Live on eBay" go straight into a sale or an ad campaign.
  const extraTools = store.canEdit && may.promotions
    ? (['sale', 'ads'] as const).map((kind) => ({ ...PROMOTION_TOOLS[kind], onPick: (items: Chosen[]) => { setHandoff({ kind, items }); open('sales'); } }))
    : [];

  return (
    <div className="space-y-4">
      <nav aria-label="Store views" className="flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800">
        {views.map(([v, label]) => (
          <button key={v} type="button" aria-current={view === v ? 'page' : undefined} onClick={() => open(v)}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${view === v ? 'border-blue-600 text-blue-700 dark:text-blue-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}>
            {label}{v === 'orders' && !!store.toSend && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-xs tabular-nums text-amber-800 dark:bg-amber-500/20 dark:text-amber-200" title="To send">{store.toSend}</span>}
          </button>
        ))}
      </nav>
      {view === 'health' ? <StoreHealth org={org} store={store} onOpen={(v, f) => open((views.find(([x]) => x === v)?.[0] ?? 'live') as View, f)} />
        : view === 'live' ? <LiveListings org={org} store={store} canSell={canSell || extraTools.length > 0} filters={filters} onFilters={onFilters} extraTools={extraTools} />
        : view === 'orders' ? <StoreOrders org={org} store={store} onChanged={onChanged} />
        : view === 'returns' ? <StoreReturns org={org} store={store} />
        : view === 'messages' ? <StoreMessages org={org} store={store} />
        : view === 'offers' ? <StoreOffers org={org} store={store} />
        : view === 'feedback' ? <StoreFeedback org={org} store={store} />
        : view === 'sales' ? <StorePromotions org={org} store={store} handoff={handoff} onHandled={() => setHandoff(null)} />
        : view === 'money' ? <StoreMoney org={org} store={store} />
        : <StoreActivity org={org} store={store} />}
      {view === 'live' && <SellingLimitCard org={org} store={store} />}
    </div>
  );
}

export default function StoreWorkspacePage({ workspace }: { workspace: Exclude<Workspace, 'auto-parts'> }) {
  // Before any child asks the API for anything.
  setWorkspace(workspace);
  const { activeOrganizationId } = useAuth();
  const org = activeOrganizationId ?? null;
  const [params, setParams] = useSearchParams();
  const { data, error, loading, reload } = useLoad(
    (signal) => (org ? storeListApi.storesWithExpired(org, signal) : Promise.resolve(null)), [org, workspace]);
  const stores = data?.stores;
  const expired = data?.disconnected ?? [];
  const may = data?.may ?? null;
  const only = stores?.length === 1 ? stores[0] : undefined;
  const store = stores?.find((s) => s.storeId === params.get('store')) ?? only;

  return (
    <main className="space-y-5 text-slate-900 dark:text-slate-100">
      <header>
        {store && !only && (
          <button type="button" className="mb-1 inline-flex items-center gap-1 text-sm text-blue-700 hover:underline dark:text-blue-300" onClick={() => setParams({})}>
            <ArrowLeft className="h-4 w-4" /> All stores
          </button>
        )}
        <h1 className="text-2xl font-bold">{store ? store.storeName : 'Store workspace'}</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {store
            ? `${marketplace(store.marketplaceId).label} · ${WORKSPACE_LABEL[workspace]}`
            : 'Each connected eBay store: its live listings, orders, returns, buyer messages, offers, feedback, sales and payouts.'}
        </p>
      </header>
      <Notice error={error} />
      {!org ? <Empty title="Your account has no workspace access" />
        : !stores && loading ? <p role="status" className="text-sm">Loading your stores…</p>
          : !stores || !may || error ? null
            : !stores.length ? <Empty title={expired.length ? 'None of your stores is connected to eBay' : 'No stores for you yet'}>{expired.length ? 'Reconnect a store under Stores.' : 'Ask an admin to connect a store and give you access to it.'}</Empty>
              : store ? <StoreMayProvider may={may}><Workspace key={store.storeId} org={org} store={store} may={may} onChanged={reload} /></StoreMayProvider>
                : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{stores.map((s) => <StoreCard key={s.storeId} store={s} onOpen={() => setParams({ store: s.storeId })} />)}</div>}
      {!store && expired.length > 0 && (
        <p className="text-sm text-slate-500">
          Not shown because their eBay login has expired: {expired.map((s) => s.storeName).join(', ')}. <Link className="text-blue-700 underline dark:text-blue-300" to={storeSettingsPath(workspace)}>Reconnect under Stores</Link>
        </p>
      )}
    </main>
  );
}
