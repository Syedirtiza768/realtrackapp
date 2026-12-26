import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Badge, Empty, Notice, btn, card, field, fmtDate, useAction, useLoad } from '../stock/stockUi';
import { Choice, ReadLine } from './DeskUi';
import QuestionPanel from './QuestionPanel';
import { inboxApi, type InboxQuestion, type InboxStore, type StoreInbox } from './inboxApi';
import { setWorkspace, storeSettingsPath } from './storeWorkspace';

/**
 * Buyer questions of every Fashion store in one list, unanswered first, with
 * answers drafted by Claude that a person sends. Rules: docs/product/store-inbox.md
 */
const STATUS = [['waiting', 'Waiting for us'], ['all', 'All']] as const;
const DAYS = [['7', '7 days'], ['30', '30 days'], ['90', '90 days']] as const;
const plain = (code: string) => code.replace(/_/g, ' ');

function waited(askedAt: string | null): { text: string; late: boolean } | null {
  if (!askedAt) return null;
  const hours = Math.floor((Date.now() - new Date(askedAt).getTime()) / 3600_000);
  if (hours < 1) return { text: 'just now', late: false };
  // eBay asks sellers to answer within one day.
  return { text: hours < 24 ? `waits ${hours} h` : `waits ${Math.floor(hours / 24)} d`, late: hours >= 24 };
}

function Drafts({ org, data, onChanged }: { org: string; data: StoreInbox; onChanged: () => void }) {
  const action = useAction();
  const change = async (s: InboxStore) => {
    if (await action.run(() => inboxApi.setDrafts(org, s.storeId, !s.drafts.on), `Reply drafts are ${s.drafts.on ? 'off' : 'on'} for ${s.storeName}`)) onChanged();
  };
  return (
    <details className={`${card} text-sm`}>
      <summary className="cursor-pointer font-medium">Reply drafts by Claude: {data.stores.filter((s) => s.drafts.on).map((s) => s.storeName).join(', ') || 'off for every store'}</summary>
      <div className="mt-3 space-y-3">
        <p className="text-slate-600 dark:text-slate-300">
          When a question is opened, Claude writes an answer from the listing, the measurements, the shipping terms and the buyer's orders. A person checks it and sends it. Returns, refunds, cancellations, address changes, authenticity and complaints never get a draft.
          The question and those facts go to Anthropic; the buyer's name and address from the order do not.
        </p>
        {!data.draftsReady && <p className="text-amber-800 dark:text-amber-300">The Anthropic key is not set on the server, so no draft can be written.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {data.stores.map((s) => (
            <li key={s.storeId} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-40 font-medium">{s.storeName}</span>
              <Badge tone={s.drafts.on ? 'green' : 'slate'}>{s.drafts.on ? 'On' : 'Off'}</Badge>
              {s.drafts.sent > 0 && <span className="text-slate-500">{s.drafts.asIs} of {s.drafts.sent} drafts sent unchanged in 30 days</span>}
              {data.may.automate && s.canEdit && <button type="button" className={`${btn} ml-auto`} disabled={action.busy} aria-label={`Switch reply drafts ${s.drafts.on ? 'off' : 'on'} for ${s.storeName}`} onClick={() => void change(s)}>Switch {s.drafts.on ? 'off' : 'on'}</button>}
            </li>
          ))}
        </ul>
        {!data.may.automate && <p className="text-xs text-slate-500">Your account may not change this.</p>}
        <Notice error={action.error} message={action.message} />
      </div>
    </details>
  );
}

function Row({ q, store, done, onOpen }: { q: InboxQuestion; store: InboxStore; done: boolean; onOpen: () => void }) {
  const open = q.status !== 'Answered' && !q.repliedOnEbay && !done;
  const wait = open ? waited(q.askedAt) : null;
  return (
    <li>
      <button type="button" onClick={onOpen} className={`${card} flex w-full flex-col gap-1 text-left hover:border-blue-400 focus-visible:outline-2 focus-visible:outline-blue-500`}>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <strong>{q.buyer}</strong>
          <Badge>{store.storeName}</Badge>
          {open ? <Badge tone={wait?.late ? 'red' : 'amber'}>Waiting for us{wait ? ` · ${wait.text}` : ''}</Badge>
            : <Badge tone="green">{q.status !== 'Answered' && !done ? 'Replied on eBay' : 'Answered'}</Badge>}
          {q.order && <Badge tone="blue">{q.order.sameItem ? 'Bought this' : 'Has an order'}{q.order.status ? `: ${plain(q.order.status)}` : ''}</Badge>}
          <span className="text-xs text-slate-500">{fmtDate(q.askedAt)}</span>
        </span>
        {q.itemTitle && <span className="truncate text-xs text-slate-500">{q.itemTitle}</span>}
        <span className="line-clamp-2 break-words text-sm text-slate-700 dark:text-slate-200">{q.body || q.subject}</span>
      </button>
    </li>
  );
}

function Inbox({ org }: { org: string }) {
  const [params, setParams] = useSearchParams();
  const only = params.get('store') ?? '';
  const [status, setStatus] = useState<'waiting' | 'all'>('waiting');
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [refresh, setRefresh] = useState(0);
  const [openId, setOpenId] = useState<{ storeId: string; messageId: string } | null>(null);
  const [sent, setSent] = useState('');
  // eBay needs a moment before its list shows an answer.
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const { data, error, loading, reload } = useLoad(
    (signal) => inboxApi.list(org, { status, days: Number(days), refresh: refresh > 0 }, signal), [org, status, days, refresh]);
  const stores = new Map(data?.stores.map((s) => [s.storeId, s]));
  const picked = stores.get(only);
  const items = (data?.items ?? []).filter((q) => (!picked || q.storeId === only) && !(status === 'waiting' && done.has(q.messageId)));
  const waiting = items.filter((q) => q.status !== 'Answered' && !q.repliedOnEbay && !done.has(q.messageId)).length;
  const opened = openId && data?.items.find((q) => q.messageId === openId.messageId && q.storeId === openId.storeId);
  const openedStore = opened && stores.get(opened.storeId);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-medium">Store
          <select className={`${field} min-w-52`} value={picked ? only : ''} onChange={(e) => setParams(e.target.value ? { store: e.target.value } : {}, { replace: true })}>
            <option value="">All stores{data ? ` (${data.waiting})` : ''}</option>
            {data?.stores.map((s) => <option key={s.storeId} value={s.storeId}>{s.storeName} ({s.error ? 'not read' : s.waiting})</option>)}
          </select>
        </label>
        <Choice label="Which questions" value={status} options={STATUS} onChange={setStatus} />
        <Choice label="How far back" value={days} options={DAYS} onChange={setDays} />
      </div>
      <ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)}>
        {data && <span><strong className="tabular-nums">{waiting}</strong> waiting for an answer{status === 'all' ? ` · ${items.length} in all` : ''}</span>}
      </ReadLine>
      <Notice error={error} message={sent} />
      {data?.stores.filter((s) => s.error && (!picked || s === picked)).map((s) => <p key={s.storeId} role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"><strong>{s.storeName}</strong> could not be read: {s.error}</p>)}
      {data && <Drafts org={org} data={data} onChanged={reload} />}
      {!data ? loading && <p role="status" className="text-sm">Reading the questions of every store from eBay…</p>
        : !data.stores.length ? <Empty title="No connected store for you yet">Connect a store under Stores, or ask an admin for access to one.</Empty>
          : !items.length ? <Empty title={status === 'waiting' ? 'No buyer is waiting for an answer' : 'No questions in this period'} />
            : <ul className="space-y-2" aria-busy={loading}>{items.map((q) => { const s = stores.get(q.storeId); return s && <Row key={`${q.storeId}${q.messageId}`} q={q} store={s} done={done.has(q.messageId)} onOpen={() => setOpenId(q)} />; })}</ul>}
      {data?.stores.some((s) => s.more && (!picked || s === picked)) && <p className="text-sm text-slate-500">There are older questions that are not shown. Choose a shorter period, or open the store's own Messages view.</p>}
      <p className="text-sm text-slate-500">
        Messages that are not a question about a listing, and eBay's own, are in each store's <Link className="text-blue-700 underline dark:text-blue-300" to={`/fashion/store-workspace${picked ? `?store=${only}&view=messages` : ''}`}>Messages view</Link>.
        {!!data?.disconnected.length && <> Not shown because their eBay login has expired: {data.disconnected.map((s) => s.storeName).join(', ')}. <Link className="text-blue-700 underline dark:text-blue-300" to={storeSettingsPath('fashion')}>Reconnect under Stores</Link></>}
      </p>
      {opened && openedStore && data && (
        <QuestionPanel key={opened.messageId} org={org} store={openedStore} q={opened} days={data.days} canAnswer={openedStore.canEdit && data.may.answer}
          drafts={openedStore.drafts.on && data.draftsReady} answered={opened.status === 'Answered' || opened.repliedOnEbay || done.has(opened.messageId)}
          note={(
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge>{openedStore.storeName}</Badge>
              {opened.order && <Link className="text-blue-700 hover:underline dark:text-blue-300" to={`/fashion/store-workspace?store=${opened.storeId}&view=orders`}>Order {opened.order.number}{opened.order.status ? `: ${plain(opened.order.status)}` : ''}{opened.order.sameItem ? '' : ' (another item)'}</Link>}
              {opened.repliedOnEbay && <span className="text-amber-800 dark:text-amber-300">Someone already replied to this in eBay's own messages.</span>}
            </div>
          )}
          onClose={() => setOpenId(null)}
          onSent={(m) => { setOpenId(null); setSent(m); setDone((cur) => new Set(cur).add(opened.messageId)); reload(); }} />
      )}
    </div>
  );
}

export default function StoreInboxPage() {
  // Before any child asks the API for anything.
  setWorkspace('fashion');
  const { activeOrganizationId: org } = useAuth();
  return (
    <main className="space-y-5 text-slate-900 dark:text-slate-100">
      <header>
        <h1 className="text-2xl font-bold">Inbox</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Questions from buyers in all your Fashion stores, the longest waiting first.</p>
      </header>
      {org ? <Inbox org={org} /> : <Empty title="Your account has no workspace access" />}
    </main>
  );
}
