import { useEffect, useState } from 'react';
import { Mail, MessageCircle } from 'lucide-react';
import { Badge, Drawer, Empty, Notice, PrimaryButton, btn, card, fmtDate, td, th, useAction, useLoad } from '../stock/stockUi';
import { Choice, DeskLog, ItemLink, NotAllowed, ReadLine, ReplyBox, type DeskProps } from './DeskUi';
import { storeDeskApi, type BuyerQuestion, type InboxMessage } from './storeDeskApi';
import { useStoreMay } from './storeWorkspace';

/**
 * Questions from buyers, answered from here, and the store's eBay inbox.
 * Read from eBay when the view opens. Rules: docs/product/store-workspace.md
 */
const STATUS = [['waiting', 'Waiting for us'], ['answered', 'Answered'], ['all', 'All']] as const;
const DAYS = [['7', '7 days'], ['30', '30 days'], ['90', '90 days']] as const;
type Status = (typeof STATUS)[number][0];

function QuestionPanel({ org, store, q, canAnswer, onClose, onSent }: DeskProps & { q: BuyerQuestion; canAnswer: boolean; onClose: () => void; onSent: (message: string) => void }) {
  const [body, setBody] = useState('');
  const [showOnListing, setShowOnListing] = useState(false);
  const action = useAction();
  const text = body.trim();
  async function send() {
    if (text.length < 2 || action.busy) return;
    if (showOnListing && !window.confirm('Show this answer on the listing, where every buyer can read it?')) return;
    const out = await action.run(() => storeDeskApi.answerQuestion(org, store.storeId, {
      messageId: q.messageId, buyer: q.buyer, itemId: q.itemId ?? undefined, body: text, showOnListing,
    }));
    if (out) onSent(`${out.result}: ${q.buyer}`);
  }
  return (
    <Drawer title={`Question from ${q.buyer}`} subtitle={q.itemTitle ? <ItemLink store={store} itemId={q.itemId}>{q.itemTitle}</ItemLink> : store.storeName} onClose={onClose}>
      <div className="space-y-4">
        <div className={`${card} space-y-2`}>
          <p className="text-xs text-slate-500">{fmtDate(q.askedAt)}{q.questionType && q.questionType !== 'General' ? ` · about ${q.questionType.toLowerCase()}` : ''}</p>
          <p className="whitespace-pre-wrap break-words text-sm">{q.body}</p>
          {q.pictures.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {q.pictures.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer"><img src={url} alt="Sent by the buyer" loading="lazy" referrerPolicy="no-referrer" className="h-20 w-20 rounded-md border border-slate-200 object-cover dark:border-slate-700" /></a></li>)}
            </ul>
          )}
        </div>
        {q.answers.map((a, i) => <div key={i} className={`${card} border-emerald-200 dark:border-emerald-900`}><p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">Our answer</p><p className="mt-1 whitespace-pre-wrap break-words text-sm">{a}</p></div>)}
        {q.status === 'Answered' && !q.answers.length && <p className="text-sm text-slate-500">eBay marks this as answered. It does not send the earlier answer along; another one can still be sent.</p>}
        {canAnswer ? (
          <>
            <ReplyBox storeId={store.storeId} kind="message" label="Your answer" value={body} onChange={setBody} max={2000} onSend={() => void send()} />
            {q.itemId && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={showOnListing} onChange={(e) => setShowOnListing(e.target.checked)} /> <span>Also show on the listing<span className="block text-xs text-slate-500">Useful when many buyers ask the same thing. Leave it off for anything personal.</span></span></label>}
            <Notice error={action.error} />
            <PrimaryButton disabled={action.busy || text.length < 2} onClick={() => void send()}>{action.busy ? 'Sending…' : `Send to ${q.buyer}`}</PrimaryButton>
          </>
        ) : <p className="text-sm text-slate-500">Your account can read questions but not answer them.</p>}
      </div>
    </Drawer>
  );
}

function Questions({ org, store, canAnswer, onSent, tick }: DeskProps & { canAnswer: boolean; onSent: (message: string) => void; tick: number }) {
  const [status, setStatus] = useState<Status>('waiting');
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState<BuyerQuestion | null>(null);
  useEffect(() => { setPage(1); }, [status, days]);
  const { data, error, loading } = useLoad(
    (signal) => storeDeskApi.questions(org, store.storeId, { status, days: Number(days), page, refresh: refresh > 0 }, signal),
    [org, store.storeId, status, days, page, refresh, tick]);
  const items = data?.items ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Choice label="Which questions" value={status} options={STATUS} onChange={setStatus} />
        <Choice label="How far back" value={days} options={DAYS} onChange={setDays} />
      </div>
      <ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)}>
        {data && <span><strong className="tabular-nums">{data.total.toLocaleString()}</strong> {status === 'waiting' ? 'waiting for an answer' : status === 'answered' ? 'answered' : 'in all'}</span>}
      </ReadLine>
      <Notice error={error} />
      {loading && !data ? <p role="status" className="text-sm">Reading questions from eBay…</p> : !items.length && !error ? (
        <Empty title={status === 'waiting' ? 'No buyer is waiting for an answer' : 'No questions in this period'}>{status === 'waiting' ? 'New questions appear here as soon as eBay has them.' : undefined}</Empty>
      ) : (
        <ul className="space-y-2">
          {items.map((q) => (
            <li key={q.messageId}>
              <button type="button" onClick={() => setOpen(q)} className={`${card} flex w-full flex-col gap-1 text-left hover:border-blue-400 focus-visible:outline-2 focus-visible:outline-blue-500`}>
                <span className="flex flex-wrap items-center gap-2 text-sm">
                  <strong>{q.buyer}</strong>
                  <Badge tone={q.status === 'Unanswered' ? 'amber' : 'green'}>{q.status === 'Unanswered' ? 'Waiting for us' : 'Answered'}</Badge>
                  <span className="text-xs text-slate-500">{fmtDate(q.askedAt)}</span>
                </span>
                {q.itemTitle && <span className="truncate text-xs text-slate-500">{q.itemTitle}</span>}
                <span className="line-clamp-2 break-words text-sm text-slate-700 dark:text-slate-200">{q.body || q.subject}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {data && data.pages > 1 && (
        <div className="flex items-center gap-3 text-sm">
          <button type="button" className={btn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {data.pages}</span>
          <button type="button" className={btn} disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
      {open && <QuestionPanel org={org} store={store} q={open} canAnswer={canAnswer} onClose={() => setOpen(null)} onSent={(m) => { setOpen(null); onSent(m); }} />}
    </div>
  );
}

function InboxPanel({ org, store, m, onClose }: DeskProps & { m: InboxMessage; onClose: () => void }) {
  const { data, error, loading } = useLoad((signal) => storeDeskApi.inboxMessage(org, store.storeId, m.messageId, signal), [org, store.storeId, m.messageId]);
  return (
    <Drawer wide title={m.subject || 'Message'} subtitle={`${m.sender} · ${fmtDate(m.receivedAt)}`} onClose={onClose}>
      <div className="space-y-3">
        {m.itemTitle && <p className="text-sm"><ItemLink store={store} itemId={m.itemId}>{m.itemTitle}</ItemLink></p>}
        <Notice error={error} />
        {loading && !data ? <p role="status" className="text-sm">Reading the message from eBay…</p> : data && <p className={`${card} whitespace-pre-wrap break-words text-sm`}>{data.text || 'This message has no text.'}</p>}
        {m.canReply && <p className="text-xs text-slate-500">A question about a listing can be answered under "Buyer questions". Other messages are answered on eBay.</p>}
      </div>
    </Drawer>
  );
}

function Inbox({ org, store }: DeskProps) {
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState<InboxMessage | null>(null);
  const { data, error, loading, setData } = useLoad(
    (signal) => storeDeskApi.inbox(org, store.storeId, { days: 30, page, refresh: refresh > 0 }, signal), [org, store.storeId, page, refresh]);
  const items = data?.items ?? [];
  const read = (m: InboxMessage) => {
    setOpen(m);
    // Opening it marks it read on eBay too.
    if (data && !m.read) setData({ ...data, unread: Math.max(0, data.unread - 1), items: data.items.map((x) => (x.messageId === m.messageId ? { ...x, read: true } : x)) });
  };
  return (
    <div className="space-y-4">
      <ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)}>
        {data && <span><strong className="tabular-nums">{data.unread}</strong> unread on this page · last 30 days</span>}
      </ReadLine>
      <Notice error={error} />
      {loading && !data ? <p role="status" className="text-sm">Reading the inbox from eBay…</p> : !items.length && !error ? <Empty title="The inbox is empty for the last 30 days" /> : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[44rem]">
            <thead><tr>{['From', 'Subject', 'Received', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.messageId} className={`border-t border-slate-200 dark:border-slate-800 ${m.read ? '' : 'font-semibold'}`}>
                  <td className={`${td} whitespace-nowrap`}>{m.sender}</td>
                  <td className={td}><button type="button" className="max-w-xl truncate text-left text-blue-700 hover:underline dark:text-blue-300" onClick={() => read(m)}>{m.subject || '(no subject)'}</button>{m.itemTitle && <span className="block max-w-xl truncate text-xs font-normal text-slate-500">{m.itemTitle}</span>}</td>
                  <td className={`${td} whitespace-nowrap font-normal`}>{fmtDate(m.receivedAt)}</td>
                  <td className={td}>{!m.read ? <Badge tone="blue">New</Badge> : m.replied ? <Badge tone="green">Replied</Badge> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center gap-3 text-sm">
        <button type="button" className={btn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</button>
        <span>Page {page}</span>
        <button type="button" className={btn} disabled={!data?.more} onClick={() => setPage(page + 1)}>Older</button>
      </div>
      {open && <InboxPanel org={org} store={store} m={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

export default function StoreMessages({ org, store }: DeskProps) {
  const may = useStoreMay();
  const [tab, setTab] = useState<'questions' | 'inbox'>('questions');
  const [sent, setSent] = useState('');
  const [tick, setTick] = useState(0);
  if (!may.buyers) return <NotAllowed what="read buyer messages" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={tab === 'questions'} className={`${btn} ${tab === 'questions' ? '!border-blue-500 !text-blue-700 dark:!text-blue-300' : ''}`} onClick={() => setTab('questions')}><MessageCircle className="h-4 w-4" /> Buyer questions</button>
        <button type="button" aria-pressed={tab === 'inbox'} className={`${btn} ${tab === 'inbox' ? '!border-blue-500 !text-blue-700 dark:!text-blue-300' : ''}`} onClick={() => setTab('inbox')}><Mail className="h-4 w-4" /> eBay inbox</button>
      </div>
      <Notice message={sent} />
      {tab === 'questions'
        ? <Questions org={org} store={store} canAnswer={store.canEdit && may.answer} tick={tick} onSent={(m) => { setSent(m); setTick((n) => n + 1); }} />
        : <Inbox org={org} store={store} />}
      <DeskLog org={org} store={store} kind="buyers" tick={tick} />
    </div>
  );
}
