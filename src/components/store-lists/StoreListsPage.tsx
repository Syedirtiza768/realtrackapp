import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, FileDown, FileUp, Image, Percent, Plus, RefreshCw, Send, Settings2, Tag, Trash2, Upload, XCircle } from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';
import {
  Badge, Empty, Notice, PrimaryButton, Thumb, btn, card, fmtDay, fmtMoney, td, th, useAction, useLoad,
} from '../stock/stockUi';
import {
  FIELD_LABEL, STAGES, STAGE_LABEL, STAGE_TONE, marketplace, storeListApi, useAutoPartsWorkspace,
  type StoreListItem, type StoreListStage, type StoreListStore,
} from './storeListApi';
import { ExportPanel, ImportPanel } from './StoreListFiles';
import { PricePanel, PriceRulePanel, PublishPanel, SendPricesPanel, describeRule, priceToSend } from './StoreListPanels';
import LiveListings, { BatchProgress, Pager, StoreActivity } from './LiveListings';
import { LiveBulkPanel, LiveEditPanel, type BulkAction, type Chosen } from './LivePanels';
import { StoreDesigns } from './StoreDesigns';
import PhotoTemplates, { PhotoPreviewPanel } from './PhotoTemplates';
import StoreOrders from './StoreOrders';
import StoreReturns from './StoreReturns';
import StoresAttention from './StoresAttention';
import StoreListsOverview from './StoreListsOverview';
import StoreFilters, { LIST_ONLY_FILTERS, LIVE_FILTERS, PART_FILTERS, PART_SORTS } from './StoreFilters';
import StoreFeedback from './StoreFeedback';
import StoreHealth from './StoreHealth';
import StoreMessages from './StoreMessages';
import StoreMoney from './StoreMoney';
import StoreOffers from './StoreOffers';
import StorePromotions, { PROMOTION_TOOLS, type PromotionHandoff } from './StorePromotions';
import { setWorkspace, useStoreMay } from './storeWorkspace';

/**
 * One workspace per connected eBay store: the parts its team picked, the parts
 * not live there yet, everything it has on eBay, its orders and returns, and
 * its photo templates.
 * Rules: docs/product/store-lists.md and docs/product/store-workspace.md
 */
const VIEWS = [
  ['list', 'Parts in this store'],
  ['not_live', 'Not live yet'],
  ['live', 'Live on eBay'],
  ['health', 'Health'],
  ['orders', 'Orders'],
  ['returns', 'Returns'],
  ['messages', 'Messages'],
  ['offers', 'Offers'],
  ['feedback', 'Feedback'],
  ['sales', 'Sales & ads'],
  ['money', 'Money'],
  ['photos', 'Photo templates'],
  ['designs', 'Listing design'],
  ['activity', 'Changes'],
] as const;
type View = (typeof VIEWS)[number][0];
/** Every filter any view uses; they are dropped when the view changes. */
const FILTER_KEYS = [...new Set([...PART_FILTERS, ...LIST_ONLY_FILTERS, ...LIVE_FILTERS].map((s) => s.key)), 'stage', 'sort'];

type Panel = { kind: 'rule' | 'import' } | { kind: 'price' | 'publish' | 'send' | 'export'; items: StoreListItem[] }
  | { kind: 'edit' | 'preview'; item: StoreListItem } | { kind: 'live'; action: BulkAction; items: Chosen[] };
const SOURCE_LABEL = { typed: 'Set for this store', rule: 'Store rule', pim: 'PIM price' } as const;

const total = (counts: StoreListStore['counts']) => STAGES.reduce((n, s) => n + (counts[s] ?? 0), 0);

function StoreCard({ store, onOpen }: { store: StoreListStore; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={`${card} flex w-full flex-col items-stretch justify-start gap-3 text-left hover:border-blue-400 focus-visible:outline-2 focus-visible:outline-blue-500`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-semibold text-slate-900 dark:text-slate-100">{store.storeName}</p>
          <p className="text-xs text-slate-500">{marketplace(store.marketplaceId).label}{store.canEdit ? '' : ' · view only'}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {store.teams.length
          ? store.teams.map((t) => <Badge key={t.id}><span className="mr-1 h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} />{t.name}</Badge>)
          : <span className="text-xs text-slate-500">No team yet</span>}
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <div>
          <dt className="text-xs text-slate-500">All live on eBay</dt>
          <dd className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">{store.onEbay == null ? '…' : store.onEbay.toLocaleString()}</dd>
        </div>
        {!!store.toSend && (
          <div>
            <dt className="text-xs text-slate-500">Orders to send</dt>
            <dd className="font-semibold tabular-nums text-amber-700 dark:text-amber-300">{store.toSend.toLocaleString()}</dd>
          </div>
        )}
        {STAGES.filter((s) => store.counts[s] || s === 'picked' || s === 'live').map((s) => (
          <div key={s}>
            <dt className="text-xs text-slate-500">{s === 'live' ? 'Live from our catalogue' : STAGE_LABEL[s]}</dt>
            <dd className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">{(store.counts[s] ?? 0).toLocaleString()}</dd>
          </div>
        ))}
      </dl>
    </button>
  );
}

function OtherStores({ item }: { item: StoreListItem }) {
  if (!item.otherStores.length) return <span className="text-slate-400">—</span>;
  const live = item.otherStores.filter((s) => s.live).length;
  return (
    <span title={item.otherStores.map((s) => `${s.storeName}${s.live ? ' (live)' : ''}`).join(', ')}>
      {item.otherStores.length === 1 ? item.otherStores[0].storeName : `${item.otherStores.length} stores`}
      {live > 0 && <span className="block text-xs text-slate-500">{item.otherStores.length === 1 ? 'live' : `${live} live`}</span>}
    </span>
  );
}

function Reason({ item }: { item: StoreListItem }) {
  const text = item.stage === 'failed' ? item.publishError : item.stage === 'needs_work' ? item.checkErrors?.join('; ') : null;
  if (!text) return null;
  return <p title={text} className={`mt-1 line-clamp-3 max-w-56 text-xs ${item.stage === 'failed' ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'}`}>{text}</p>;
}

function PriceCell({ item, currency, onEdit }: { item: StoreListItem; currency: string; onEdit?: () => void }) {
  const price = fmtMoney(item.storePrice, currency);
  const differs = priceToSend(item);
  return (
    <>
      {onEdit
        ? <button type="button" onClick={onEdit} title="Change this store's price" className="font-medium text-slate-900 underline decoration-dotted underline-offset-4 hover:text-blue-700 dark:text-slate-100 dark:hover:text-blue-300">{price}</button>
        : <span className="font-medium">{price}</span>}
      <span className="block text-xs text-slate-500">{SOURCE_LABEL[item.priceSource]}</span>
      {item.pimPriceMoved && <span className="block text-xs text-amber-700 dark:text-amber-300">PIM price is now {fmtMoney(item.pimPrice, currency)}</span>}
      {item.stage === 'live' && item.livePrice && (
        <span className={`block text-xs ${differs ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500'}`}>On eBay: {fmtMoney(item.livePrice, item.liveCurrency ?? currency)}</span>
      )}
      {item.priceSendStatus === 'queued' && <span className="block text-xs text-blue-700 dark:text-blue-300">Changing on eBay…</span>}
      {item.priceSendStatus === 'failed' && <span title={item.priceSendError ?? undefined} className="block max-w-48 text-xs text-red-700 line-clamp-2 dark:text-red-300">Not changed: {item.priceSendError}</span>}
    </>
  );
}

const toChosen = (i: StoreListItem, currency: string): Chosen => ({
  itemId: i.ebayItemId!, sku: i.sku, title: i.title, imageUrl: i.imageUrl, price: i.livePrice, currency: i.liveCurrency ?? currency,
});

/** The store's list, or (`notLive`) every catalogue part that is not live in this store. */
function StoreList({ org, store, notLive, filters, onFilters, onChanged }: {
  org: string;
  store: StoreListStore;
  notLive: boolean;
  filters: Record<string, string>;
  onFilters: (next: Record<string, string | undefined>) => void;
  onChanged: () => void;
}) {
  const view = notLive ? 'not_live' : 'list';
  const stage = STAGES.find((s) => s === filters.stage) as StoreListStage | undefined;
  const key = JSON.stringify(filters);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { data, error, loading, reload } = useLoad(
    (signal) => storeListApi.items(org, store.storeId, { ...filters, view, offset }, signal), [org, store.storeId, view, key, offset]);
  const facets = useLoad((signal) => storeListApi.facets(org, store.storeId, view, signal), [org, store.storeId, view]).data;
  const setup = useLoad((signal) => storeListApi.photoSetup(org, store.storeId, signal), [org, store.storeId]).data;
  const action = useAction();
  const site = marketplace(store.marketplaceId);
  const { has } = usePermissions();
  const canSell = store.canEdit && has('ebay.publish');
  const [panel, setPanel] = useState<Panel | null>(null);
  const [batch, setBatch] = useState<string | null>(null);
  const [ruleTick, setRuleTick] = useState(0);
  const rule = useLoad((signal) => storeListApi.rule(org, store.storeId, signal), [org, store.storeId, ruleTick]).data?.rule ?? null;
  const waiting = !!data?.counts.publishing || !!data?.items.some((i) => i.priceSendStatus === 'queued');

  // Follow publishes and price changes until eBay has answered.
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(reload, 5000);
    return () => window.clearInterval(timer);
  }, [waiting, reload]);

  useEffect(() => { setOffset(0); }, [key]);
  useEffect(() => { setSelected(new Set()); }, [key, offset]);

  const items = data?.items ?? [];
  const counts = data?.counts ?? {};
  const chosen = items.filter((i) => selected.has(i.catalogProductId));
  const listed = chosen.filter((i) => i.id);
  const unlisted = chosen.filter((i) => !i.id);
  const toSend = chosen.filter(priceToSend);
  const toPublish = chosen.filter((i) => !['live', 'publishing', 'sold_out'].includes(i.stage));
  const live = chosen.filter((i) => i.stage === 'live' && i.ebayItemId);
  const relistable = chosen.filter((i) => i.stage === 'ended' && i.ebayItemId);
  const changed = () => { reload(); onChanged(); };
  const queued = (batchId: string) => { setBatch(batchId); setSelected(new Set()); reload(); };
  const allChecked = items.length > 0 && items.every((i) => selected.has(i.catalogProductId));
  const filtered = Object.keys(filters).some((k) => k !== 'sort');
  const toggle = (id: string) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  async function remove() {
    const ids = listed.map((i) => i.catalogProductId);
    if (!window.confirm(`Remove ${ids.length} part${ids.length === 1 ? '' : 's'} from the ${store.storeName} list? The parts stay in the catalogue.`)) return;
    const out = await action.run(() => storeListApi.remove(org, store.storeId, ids), (r) =>
      `${r.removed} removed.${r.stillLive ? ` ${r.stillLive} stayed because ${r.stillLive === 1 ? 'it is' : 'they are'} live on eBay; end the listing first.` : ''}`);
    if (out) { setSelected(new Set()); changed(); }
  }
  async function addToList() {
    const out = await action.run(() => storeListApi.add(org, store.storeId, { kind: 'products', ids: unlisted.map((i) => i.catalogProductId) }), (r) =>
      `${r.added} added to ${store.storeName}.${r.blockedCount ? ` ${r.blockedCount} can't be sold on eBay yet: ${r.blocked.map((b) => `${b.sku} (${b.reason})`).join('; ')}` : ''}`);
    if (out) { setSelected(new Set()); changed(); }
  }
  const openLive = (a: BulkAction, list: StoreListItem[]) => setPanel({ kind: 'live', action: a, items: list.map((i) => toChosen(i, site.currency)) });

  return (
    <div className="space-y-4">
      {notLive && <p className="text-sm text-slate-600 dark:text-slate-300">Every auto part in the catalogue that has no active listing in {store.storeName}. Choose parts and publish them here; they join the store's list on the way.</p>}
      <nav aria-label="Stages" className="flex flex-wrap gap-2">
        {[undefined, ...STAGES.filter((s) => counts[s] || s === stage)].map((s) => (
          <button key={s ?? 'all'} type="button" aria-pressed={stage === s} onClick={() => onFilters({ stage: s })}
            className={`${btn} ${stage === s ? '!border-blue-600 !bg-blue-50 !text-blue-800 dark:!bg-blue-500/20 dark:!text-blue-100' : ''}`}>
            {s ? STAGE_LABEL[s] : 'All'} <span className="tabular-nums text-slate-500">{(s ? counts[s] ?? 0 : total(counts)).toLocaleString()}</span>
          </button>
        ))}
      </nav>
      <StoreFilters specs={notLive ? PART_FILTERS : [...PART_FILTERS, ...LIST_ONLY_FILTERS]} values={filters} sorts={PART_SORTS} defaultSort="added" facets={facets} onApply={onFilters} />
      <div className="flex flex-wrap gap-2">
        {store.canEdit && !notLive && (
          <button type="button" className={btn} disabled={action.busy} title="Adds catalogue parts that are already live in this store"
            onClick={() => void action.run(() => storeListApi.sync(org, store.storeId), 'Looking for catalogue parts already live in this store. Reload the page in a minute to see them.')}>
            <RefreshCw className="h-4 w-4" /> Bring in live listings
          </button>
        )}
        {canSell && (
          <button type="button" className={btn} title={rule ? describeRule(rule, site.currency) : 'No rule: parts use the PIM price'} onClick={() => setPanel({ kind: 'rule' })}>
            <Percent className="h-4 w-4" /> {rule ? 'Price rule on' : 'Price rule'}
          </button>
        )}
        {!notLive && !!data?.total && (
          <button type="button" className={btn} title="Download parts to enrich outside Omni Core" onClick={() => setPanel({ kind: 'export', items: listed })}>
            <FileDown className="h-4 w-4" /> Export
          </button>
        )}
        {canSell && !notLive && (
          <button type="button" className={btn} title="Bring back a filled-in export" onClick={() => setPanel({ kind: 'import' })}>
            <FileUp className="h-4 w-4" /> Import
          </button>
        )}
      </div>
      {batch && <BatchProgress org={org} store={store} batchId={batch} onChanged={changed} />}
      {store.canEdit && selected.size > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-900/50 dark:bg-blue-950">
          <span className="mr-1 text-sm font-medium text-blue-800 dark:text-blue-200">{selected.size} selected</span>
          {canSell && toPublish.length > 0 && <PrimaryButton onClick={() => setPanel({ kind: 'publish', items: toPublish })}><Upload className="h-4 w-4" /> Publish{toPublish.length !== selected.size ? ` ${toPublish.length}` : ''}</PrimaryButton>}
          {unlisted.length > 0 && <button type="button" className={btn} disabled={action.busy} onClick={() => void addToList()}><Plus className="h-4 w-4" /> Add {unlisted.length} to list</button>}
          {canSell && listed.length > 0 && <button type="button" className={btn} onClick={() => setPanel({ kind: 'price', items: listed })}><Tag className="h-4 w-4" /> Set store price</button>}
          {canSell && toSend.length > 0 && <button type="button" className={btn} onClick={() => setPanel({ kind: 'send', items: toSend })}><Send className="h-4 w-4" /> Send {toSend.length} price{toSend.length === 1 ? '' : 's'} to eBay</button>}
          {canSell && live.length > 0 && <>
            <button type="button" className={btn} onClick={() => openLive('photos', live)}><Image className="h-4 w-4" /> Photo template</button>
            <button type="button" className={btn} onClick={() => openLive('policies', live)}><Settings2 className="h-4 w-4" /> Policies</button>
            <button type="button" className={btn} onClick={() => openLive('end', live)}><XCircle className="h-4 w-4" /> End {live.length}</button>
          </>}
          {canSell && relistable.length > 0 && <button type="button" className={btn} onClick={() => openLive('relist', relistable)}>Relist {relistable.length}</button>}
          {listed.length > 0 && <button type="button" className={btn} onClick={() => setPanel({ kind: 'export', items: listed })}><FileDown className="h-4 w-4" /> Export</button>}
          {listed.length > 0 && <button type="button" className={btn} disabled={action.busy} onClick={() => void remove()}><Trash2 className="h-4 w-4" /> Remove from list</button>}
        </div>
      )}
      <Notice error={action.error || error} message={action.message} />
      {loading && !data ? <p role="status" className="text-sm">Loading parts…</p> : !items.length && !error ? (
        <Empty title={filtered ? 'No parts match' : notLive ? 'Every part is live here' : 'This list is empty'}>
          {filtered
            ? <button type="button" className={btn} onClick={() => onFilters(Object.fromEntries(FILTER_KEYS.map((k) => [k, undefined])))}>Clear filters</button>
            : !notLive && 'Open "Not live yet" to choose parts for this store.'}
        </Empty>
      ) : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[62rem]">
            <thead>
              <tr>
                {store.canEdit && <th className={th}><input type="checkbox" aria-label="Select all on this page" checked={allChecked}
                  onChange={() => setSelected(allChecked ? new Set() : new Set(items.map((i) => i.catalogProductId)))} /></th>}
                {['Part', 'Stage', 'Stock', 'Price here', 'Photos', 'Also in', 'Added', ''].map((h, n) => <th key={h || n} scope="col" className={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.catalogProductId} className="border-t border-slate-200 dark:border-slate-800">
                  {store.canEdit && <td className={td}><input type="checkbox" aria-label={`Select ${i.sku ?? i.title}`} checked={selected.has(i.catalogProductId)} onChange={() => toggle(i.catalogProductId)} /></td>}
                  <td className={td}>
                    <div className="flex gap-3">
                      <Thumb src={i.imageUrl} alt="" />
                      <div className="min-w-0 max-w-md">
                        <Link className="font-medium text-blue-700 hover:underline dark:text-blue-300" to={`/auto-parts/catalog/products/${i.catalogProductId}`}>{i.ownTitle ?? i.title}</Link>
                        <div className="text-xs text-slate-500">{[i.sku, i.mpn, i.brand, i.category].filter(Boolean).join(' · ')}</div>
                        {i.ownFields.length > 0 && <div className="text-xs text-violet-700 dark:text-violet-300">This store's own: {i.ownFields.map((f) => (FIELD_LABEL[f] ?? f).toLowerCase()).join(', ')}</div>}
                      </div>
                    </div>
                  </td>
                  <td className={td}>
                    <Badge tone={STAGE_TONE[i.stage]}>{STAGE_LABEL[i.stage]}</Badge>
                    {i.stage === 'live' && i.ebayItemId && (
                      <a className="mt-1 block text-xs text-blue-700 hover:underline dark:text-blue-300" href={`https://${site.site}/itm/${i.ebayItemId}`} target="_blank" rel="noreferrer">View on eBay</a>
                    )}
                    <Reason item={i} />
                  </td>
                  <td className={`${td} tabular-nums`}>{i.quantity}</td>
                  <td className={`${td} tabular-nums`}><PriceCell item={i} currency={site.currency} onEdit={canSell && i.id ? () => setPanel({ kind: 'price', items: [i] }) : undefined} /></td>
                  <td className={td}>
                    {i.photoCount > 0 && setup
                      ? <button type="button" className="text-blue-700 hover:underline dark:text-blue-300" onClick={() => setPanel({ kind: 'preview', item: i })}>{i.photoCount} · Preview</button>
                      : <span className="tabular-nums">{i.photoCount}</span>}
                    {i.photoTemplate && <span className="block text-xs text-slate-500">{i.photoTemplate === 'none' ? 'No template' : setup?.templates.find((t) => t.id === i.photoTemplate)?.name}</span>}
                  </td>
                  <td className={td}><OtherStores item={i} /></td>
                  <td className={`${td} whitespace-nowrap`}>
                    {!i.id ? '—' : i.source === 'existing' ? 'Already on eBay' : i.addedBy ?? '—'}
                    {i.addedAt && <span className="block text-xs text-slate-500">{fmtDay(i.addedAt)}</span>}
                  </td>
                  <td className={td}>{canSell && i.stage === 'live' && i.ebayItemId && <button type="button" className={btn} onClick={() => setPanel({ kind: 'edit', item: i })}>Edit</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager offset={offset} pageSize={data.pageSize} total={data.total} onChange={setOffset} />}
      {panel?.kind === 'rule' && <PriceRulePanel org={org} store={store} onClose={() => setPanel(null)} onDone={() => { setRuleTick((n) => n + 1); reload(); }} />}
      {panel?.kind === 'price' && <PricePanel org={org} store={store} items={panel.items} onClose={() => setPanel(null)} onDone={reload} />}
      {panel?.kind === 'send' && <SendPricesPanel org={org} store={store} items={panel.items} onClose={() => setPanel(null)} onDone={reload} />}
      {panel?.kind === 'export' && data && <ExportPanel org={org} store={store} items={panel.items} filter={filters} total={data.total} onClose={() => setPanel(null)} />}
      {panel?.kind === 'import' && <ImportPanel org={org} store={store} onClose={() => setPanel(null)} onDone={changed} />}
      {panel?.kind === 'publish' && <PublishPanel org={org} store={store} items={panel.items} onClose={() => setPanel(null)} onDone={changed} />}
      {panel?.kind === 'edit' && <LiveEditPanel org={org} store={store} itemId={panel.item.ebayItemId!} title={panel.item.title} onClose={() => setPanel(null)} onQueued={queued} />}
      {panel?.kind === 'live' && <LiveBulkPanel org={org} store={store} action={panel.action} items={panel.items} onClose={() => setPanel(null)} onQueued={queued} />}
      {panel?.kind === 'preview' && setup && <PhotoPreviewPanel org={org} store={store} catalogProductId={panel.item.catalogProductId} setup={setup} onClose={() => setPanel(null)} />}
    </div>
  );
}

/** One store: its views, each with its own filters kept in the page address. */
function StoreWorkspace({ org, store, stores, onChanged }: { org: string; store: StoreListStore; stores: StoreListStore[]; onChanged: () => void }) {
  const [params, setParams] = useSearchParams();
  const { has } = usePermissions();
  const canSell = store.canEdit && has('ebay.publish');
  const may = useStoreMay();
  const [handoff, setHandoff] = useState<PromotionHandoff>(null);
  /** Views that show buyers' names need the right to see orders. */
  const allowed = (v: View) => has('orders.view') || !['orders', 'returns', 'messages', 'feedback'].includes(v);
  const view: View = VIEWS.find(([v]) => v === params.get('view') && allowed(v))?.[0] ?? 'list';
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
  const views = VIEWS.filter(([v]) => allowed(v));
  const open = (v: View, found: Record<string, string> = {}) => setParams(v === 'list' ? { store: store.storeId } : { store: store.storeId, view: v, ...found });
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
      {view === 'live' ? <LiveListings org={org} store={store} canSell={canSell} filters={filters} onFilters={onFilters} extraTools={extraTools} />
        : view === 'health' ? <StoreHealth org={org} store={store} onOpen={(v, f) => open((views.find(([x]) => x === v)?.[0] ?? 'live') as View, f)} />
        : view === 'messages' ? <StoreMessages org={org} store={store} />
        : view === 'offers' ? <StoreOffers org={org} store={store} />
        : view === 'feedback' ? <StoreFeedback org={org} store={store} />
        : view === 'sales' ? <StorePromotions org={org} store={store} handoff={handoff} onHandled={() => setHandoff(null)} />
        : view === 'money' ? <StoreMoney org={org} store={store} />
        : view === 'orders' ? <StoreOrders org={org} store={store} onChanged={onChanged} />
        : view === 'returns' ? <StoreReturns org={org} store={store} />
        : view === 'photos' ? <PhotoTemplates org={org} store={store} canEdit={canSell} />
          : view === 'designs' ? <StoreDesigns org={org} store={store} stores={stores} canEdit={canSell} />
          : view === 'activity' ? <StoreActivity org={org} store={store} />
            : <StoreList key={view} org={org} store={store} notLive={view === 'not_live'} filters={filters} onFilters={onFilters} onChanged={onChanged} />}
    </div>
  );
}

export default function StoreListsPage() {
  // Before any child asks the API for anything.
  setWorkspace('auto-parts');
  const org = useAutoPartsWorkspace();
  const [params, setParams] = useSearchParams();
  const { data, error, loading, reload } = useLoad(
    (signal) => (org ? storeListApi.storesWithExpired(org, signal) : Promise.resolve(null)), [org]);
  const stores = data?.stores;
  const expired = data?.disconnected ?? [];
  const wanted = params.get('store');
  const only = stores?.length === 1 ? stores[0] : undefined;
  const overview = !wanted && params.get('view') === 'overview';
  const store = stores?.find((s) => s.storeId === wanted) ?? (overview ? undefined : only);

  return (
    <main className="space-y-5 text-slate-900 dark:text-slate-100">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          {store && !only && (
            <button type="button" className="mb-1 inline-flex items-center gap-1 text-sm text-blue-700 hover:underline dark:text-blue-300" onClick={() => setParams({})}>
              <ArrowLeft className="h-4 w-4" /> All stores
            </button>
          )}
          <h1 className="text-2xl font-bold">{store ? store.storeName : 'Store lists'}</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {store
              ? `${marketplace(store.marketplaceId).label} · ${store.teams.map((t) => t.name).join(', ') || 'No team yet'}`
              : 'Everything each connected eBay store sells, and what it could sell next. Stock is shared between stores.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {only && store && <button type="button" className={btn} onClick={() => setParams({ view: 'overview' })}>Overview</button>}
          <Link to="/auto-parts/catalog"><PrimaryButton tabIndex={-1}>Choose parts in Catalog</PrimaryButton></Link>
        </div>
      </header>
      <Notice error={error} />
      {org === null ? <Empty title="Your account has no workspace access" />
        : !stores && (loading || org === undefined) ? <p role="status" className="text-sm">Loading your stores…</p>
          : !stores || error ? null
            : !stores.length ? <Empty title={expired.length ? 'None of your stores is connected to eBay' : 'No stores for you yet'}>{expired.length ? 'Reconnect a store in Settings → eBay stores.' : 'Ask an admin to add your team to a store in Settings → Teams.'}</Empty>
              : store && org ? <StoreWorkspace key={store.storeId} org={org} store={store} stores={stores} onChanged={reload} />
                : (
                  <>
                    <nav aria-label="Store lists views" className="flex gap-1 border-b border-slate-200 dark:border-slate-800">
                      {([['', 'Stores'], ['overview', 'Overview']] as const).map(([v, label]) => (
                        <button key={label} type="button" aria-current={(v === 'overview') === overview ? 'page' : undefined} onClick={() => setParams(v ? { view: v } : {})}
                          className={`border-b-2 px-3 py-2 text-sm font-medium ${(v === 'overview') === overview ? 'border-blue-600 text-blue-700 dark:text-blue-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}>{label}</button>
                      ))}
                    </nav>
                    {overview && org
                      ? <StoreListsOverview org={org} stores={stores} expired={expired} days={Math.min(365, Math.max(1, Number(params.get('days')) || 30))}
                          onDays={(d) => setParams({ view: 'overview', days: String(d) }, { replace: true })}
                          onOpen={(id, stage) => setParams(stage ? { store: id, stage } : { store: id })} />
                      : (
                        <>
                          {org && <StoresAttention org={org} onlyWaiting onOpen={(id, view) => setParams(view ? { store: id, view } : { store: id })} />}
                          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{stores.map((s) => <StoreCard key={s.storeId} store={s} onOpen={() => setParams({ store: s.storeId })} />)}</div>
                        </>
                      )}
                  </>
                )}
      {!store && !overview && expired.length > 0 && (
        <p className="text-sm text-slate-500">
          Not shown because their eBay login has expired: {expired.map((s) => s.storeName).join(', ')}. <Link className="text-blue-700 underline dark:text-blue-300" to="/auto-parts/settings/integrations/ebay">Reconnect in Settings</Link>
        </p>
      )}
    </main>
  );
}
