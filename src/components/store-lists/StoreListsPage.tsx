import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, FileDown, FileUp, Percent, RefreshCw, Send, Tag, Trash2, Upload } from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';
import {
  Badge, Empty, Notice, PrimaryButton, Thumb, btn, card, field, fmtDay, fmtMoney, td, th, useAction, useLoad,
} from '../stock/stockUi';
import {
  FIELD_LABEL, STAGES, STAGE_LABEL, STAGE_TONE, marketplace, storeListApi, useAutoPartsWorkspace,
  type StoreListItem, type StoreListStage, type StoreListStore,
} from './storeListApi';
import { ExportPanel, ImportPanel } from './StoreListFiles';
import { PricePanel, PriceRulePanel, PublishPanel, SendPricesPanel, describeRule, priceToSend } from './StoreListPanels';

/**
 * Store lists: one list of parts per eBay store, picked from PIM by the
 * store's team. Rules: docs/product/store-lists.md
 */

type Panel = { kind: 'rule' | 'import' } | { kind: 'price' | 'publish' | 'send' | 'export'; items: StoreListItem[] };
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
        {!store.connected && <Badge tone="amber">eBay login expired</Badge>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {store.teams.length
          ? store.teams.map((t) => <Badge key={t.id}><span className="mr-1 h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} />{t.name}</Badge>)
          : <span className="text-xs text-slate-500">No team yet</span>}
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {STAGES.filter((s) => store.counts[s] || s === 'picked' || s === 'live').map((s) => (
          <div key={s}>
            <dt className="text-xs text-slate-500">{STAGE_LABEL[s]}</dt>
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

function StoreList({ org, store, onChanged }: { org: string; store: StoreListStore; onChanged: () => void }) {
  const [params, setParams] = useSearchParams();
  const stage = STAGES.find((s) => s === params.get('stage')) as StoreListStage | undefined;
  const q = params.get('q') ?? '';
  const [input, setInput] = useState(q);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { data, error, loading, reload } = useLoad(
    (signal) => storeListApi.items(org, store.storeId, { stage, q, offset }, signal), [org, store.storeId, stage, q, offset]);
  const action = useAction();
  const site = marketplace(store.marketplaceId);
  const { has } = usePermissions();
  const canSell = store.canEdit && has('ebay.publish');
  const [panel, setPanel] = useState<Panel | null>(null);
  const [ruleTick, setRuleTick] = useState(0);
  const rule = useLoad((signal) => storeListApi.rule(org, store.storeId, signal), [org, store.storeId, ruleTick]).data?.rule ?? null;
  const waiting = !!data?.counts.publishing || !!data?.items.some((i) => i.priceSendStatus === 'queued');

  // Follow publishes and price changes until eBay has answered.
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(reload, 5000);
    return () => window.clearInterval(timer);
  }, [waiting, reload]);

  useEffect(() => { setSelected(new Set()); }, [stage, q, offset]);

  function setFilter(next: Record<string, string | undefined>) {
    setOffset(0);
    setParams((cur) => {
      const p = new URLSearchParams(cur);
      for (const [k, v] of Object.entries(next)) if (v) p.set(k, v); else p.delete(k);
      return p;
    }, { replace: true });
  }

  async function remove() {
    const ids = [...selected];
    if (!window.confirm(`Remove ${ids.length} part${ids.length === 1 ? '' : 's'} from the ${store.storeName} list? The parts stay in the catalogue.`)) return;
    const out = await action.run(() => storeListApi.remove(org, store.storeId, ids), (r) =>
      `${r.removed} removed.${r.stillLive ? ` ${r.stillLive} stayed because ${r.stillLive === 1 ? 'it is' : 'they are'} live on eBay; end the listing first.` : ''}`);
    if (!out) return;
    setSelected(new Set());
    reload();
    onChanged();
  }

  const items = data?.items ?? [];
  const counts = data?.counts ?? {};
  const chosen = items.filter((i) => selected.has(i.catalogProductId));
  const toSend = chosen.filter(priceToSend);
  const toPublish = chosen.filter((i) => !['live', 'publishing', 'sold_out'].includes(i.stage));
  const changed = () => { reload(); onChanged(); };
  const allChecked = items.length > 0 && items.every((i) => selected.has(i.catalogProductId));
  const toggle = (id: string) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="space-y-4">
      {!store.connected && (
        <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          This store's eBay login has expired. When a part sells elsewhere, its listing here can't be updated and could oversell. Reconnect it in Settings → eBay stores.
        </p>
      )}
      <nav aria-label="Stages" className="flex flex-wrap gap-2">
        {[undefined, ...STAGES.filter((s) => counts[s] || s === stage || s === 'picked' || s === 'live')].map((s) => (
          <button key={s ?? 'all'} type="button" aria-pressed={stage === s} onClick={() => setFilter({ stage: s })}
            className={`${btn} ${stage === s ? 'border-blue-500 text-blue-700 dark:text-blue-300' : ''}`}>
            {s ? STAGE_LABEL[s] : 'All'} <span className="tabular-nums text-slate-500">{(s ? counts[s] ?? 0 : total(counts)).toLocaleString()}</span>
          </button>
        ))}
      </nav>
      <div className="flex flex-wrap items-end gap-2">
        <form className="flex items-end gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); setFilter({ q: input.trim() || undefined }); }}>
          <label className="text-sm font-medium">Find a part
            <input className={field} value={input} maxLength={120} placeholder="SKU, title or part number" onChange={(e) => setInput(e.target.value)} />
          </label>
          <button type="submit" className={btn}>Search</button>
        </form>
        {store.canEdit && (
          <button type="button" className={btn} disabled={action.busy}
            onClick={() => void action.run(() => storeListApi.sync(org, store.storeId), 'Checking eBay for parts already live in this store. Reload the page in a minute to see them.')}>
            <RefreshCw className="h-4 w-4" /> Bring in live listings
          </button>
        )}
        {canSell && (
          <button type="button" className={btn} title={rule ? describeRule(rule, site.currency) : 'No rule: parts use the PIM price'} onClick={() => setPanel({ kind: 'rule' })}>
            <Percent className="h-4 w-4" /> {rule ? 'Price rule on' : 'Price rule'}
          </button>
        )}
        {!!data?.total && (
          <button type="button" className={btn} title="Download parts to enrich outside Omni Core" onClick={() => setPanel({ kind: 'export', items: chosen })}>
            <FileDown className="h-4 w-4" /> Export
          </button>
        )}
        {canSell && (
          <button type="button" className={btn} title="Bring back a filled-in export" onClick={() => setPanel({ kind: 'import' })}>
            <FileUp className="h-4 w-4" /> Import
          </button>
        )}
      </div>
      {store.canEdit && selected.size > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-900/50 dark:bg-blue-950">
          <span className="mr-1 text-sm font-medium text-blue-800 dark:text-blue-200">{selected.size} selected</span>
          {canSell && <PrimaryButton disabled={!toPublish.length || !store.connected} title={!store.connected ? "This store's eBay login has expired" : toPublish.length ? undefined : 'Only parts that are not live and have stock can be published'}
            onClick={() => setPanel({ kind: 'publish', items: toPublish })}><Upload className="h-4 w-4" /> Publish{toPublish.length && toPublish.length !== selected.size ? ` ${toPublish.length}` : ''}</PrimaryButton>}
          {canSell && <button type="button" className={btn} onClick={() => setPanel({ kind: 'price', items: chosen })}><Tag className="h-4 w-4" /> Set price</button>}
          <button type="button" className={btn} onClick={() => setPanel({ kind: 'export', items: chosen })}><FileDown className="h-4 w-4" /> Export</button>
          {canSell && toSend.length > 0 && <button type="button" className={btn} disabled={!store.connected} onClick={() => setPanel({ kind: 'send', items: toSend })}><Send className="h-4 w-4" /> Send {toSend.length} price{toSend.length === 1 ? '' : 's'} to eBay</button>}
          <button type="button" className={btn} disabled={action.busy} onClick={() => void remove()}><Trash2 className="h-4 w-4" /> Remove</button>
        </div>
      )}
      <Notice error={action.error || error} message={action.message} />
      {loading && !data ? <p role="status" className="text-sm">Loading the list…</p> : !items.length && !error ? (
        <Empty title={stage || q ? 'No parts match' : 'This list is empty'}>
          {stage || q
            ? <button type="button" className={btn} onClick={() => { setInput(''); setFilter({ stage: undefined, q: undefined }); }}>Clear filters</button>
            : 'Choose parts in the Catalog and click "Add to store list".'}
        </Empty>
      ) : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[60rem]">
            <thead>
              <tr>
                {store.canEdit && <th className={th}><input type="checkbox" aria-label="Select all on this page" checked={allChecked}
                  onChange={() => setSelected(allChecked ? new Set() : new Set(items.map((i) => i.catalogProductId)))} /></th>}
                {['Part', 'Stage', 'Stock', 'Price here', 'Also in', 'Added'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id} className="border-t border-slate-200 dark:border-slate-800">
                  {store.canEdit && <td className={td}><input type="checkbox" aria-label={`Select ${i.sku ?? i.title}`} checked={selected.has(i.catalogProductId)} onChange={() => toggle(i.catalogProductId)} /></td>}
                  <td className={td}>
                    <div className="flex gap-3">
                      <Thumb src={i.imageUrl} alt="" />
                      <div className="min-w-0 max-w-md">
                        <Link className="font-medium text-blue-700 hover:underline dark:text-blue-300" to={`/auto-parts/catalog/products/${i.catalogProductId}`}>{i.ownTitle ?? i.title}</Link>
                        <div className="text-xs text-slate-500">{[i.sku, i.mpn].filter(Boolean).join(' · ')}</div>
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
                  <td className={`${td} tabular-nums`}><PriceCell item={i} currency={site.currency} onEdit={canSell ? () => setPanel({ kind: 'price', items: [i] }) : undefined} /></td>
                  <td className={td}><OtherStores item={i} /></td>
                  <td className={`${td} whitespace-nowrap`}>
                    {i.source === 'existing' ? 'Already on eBay' : i.addedBy ?? '—'}
                    <span className="block text-xs text-slate-500">{fmtDay(i.addedAt)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > data.pageSize && (
        <div className="flex items-center gap-3 text-sm">
          <button type="button" className={btn} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - data.pageSize))}>Previous</button>
          <span>{(offset + 1).toLocaleString()}–{Math.min(offset + data.pageSize, data.total).toLocaleString()} of {data.total.toLocaleString()}</span>
          <button type="button" className={btn} disabled={offset + data.pageSize >= data.total} onClick={() => setOffset(offset + data.pageSize)}>Next</button>
        </div>
      )}
      {panel?.kind === 'rule' && <PriceRulePanel org={org} store={store} onClose={() => setPanel(null)} onDone={() => { setRuleTick((n) => n + 1); reload(); }} />}
      {panel?.kind === 'price' && <PricePanel org={org} store={store} items={panel.items} onClose={() => setPanel(null)} onDone={reload} />}
      {panel?.kind === 'send' && <SendPricesPanel org={org} store={store} items={panel.items} onClose={() => setPanel(null)} onDone={reload} />}
      {panel?.kind === 'export' && data && <ExportPanel org={org} store={store} items={panel.items} filter={{ stage, q }} total={data.total} onClose={() => setPanel(null)} />}
      {panel?.kind === 'import' && <ImportPanel org={org} store={store} onClose={() => setPanel(null)} onDone={changed} />}
      {panel?.kind === 'publish' && <PublishPanel org={org} store={store} items={panel.items} onClose={() => setPanel(null)} onDone={changed} />}
    </div>
  );
}

export default function StoreListsPage() {
  const org = useAutoPartsWorkspace();
  const [params, setParams] = useSearchParams();
  const { data: stores, error, loading, reload } = useLoad(
    (signal) => (org ? storeListApi.stores(org, signal) : Promise.resolve(null)), [org]);
  const wanted = params.get('store');
  const only = stores?.length === 1 ? stores[0] : undefined;
  const store = stores?.find((s) => s.storeId === wanted) ?? only;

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
              : 'The parts each store\'s team has chosen to sell. Stock is shared between stores.'}
          </p>
        </div>
        <Link to="/auto-parts/catalog"><PrimaryButton tabIndex={-1}>Choose parts in Catalog</PrimaryButton></Link>
      </header>
      <Notice error={error} />
      {org === null ? <Empty title="Your account has no workspace access" />
        : !stores && (loading || org === undefined) ? <p role="status" className="text-sm">Loading your stores…</p>
          : !stores || error ? null
            : !stores.length ? <Empty title="No stores for you yet">Ask an admin to add your team to a store in Settings → Teams.</Empty>
              : store && org ? <StoreList key={store.storeId} org={org} store={store} onChanged={reload} />
                : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{stores.map((s) => <StoreCard key={s.storeId} store={s} onOpen={() => setParams({ store: s.storeId })} />)}</div>}
    </main>
  );
}
