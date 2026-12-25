import { useEffect, useState } from 'react';
import { MessageSquareReply, ThumbsUp } from 'lucide-react';
import { Drawer, Empty, Notice, PrimaryButton, Section, Stat, btn, card, fmtDate, fmtMoney, td, th, useAction, useLoad } from '../stock/stockUi';
import { Choice, DeskLog, ItemLink, NotAllowed, Rating, ReadLine, ReplyBox, Results, type DeskProps } from './DeskUi';
import { storeDeskApi, type FeedbackEntry, type ManyResult } from './storeDeskApi';
import { useStoreMay } from './storeWorkspace';

/**
 * Feedback buyers left for the store, replies to it, and feedback the store
 * still owes its buyers. Rules: docs/product/store-workspace.md
 */
const RATINGS = [['', 'All'], ['Negative', 'Negative'], ['Neutral', 'Neutral'], ['Positive', 'Positive']] as const;
type RatingFilter = (typeof RATINGS)[number][0];
const DEFAULT_THANKS = 'Great buyer, fast payment. Thank you!';

function ReplyPanel({ org, store, entry, onClose, onSent }: DeskProps & { entry: FeedbackEntry; onClose: () => void; onSent: (m: string) => void }) {
  const [text, setText] = useState('');
  const action = useAction();
  const body = text.trim();
  async function send() {
    if (body.length < 2 || action.busy) return;
    if (!window.confirm('Post this reply under the feedback? Everyone who looks at the store can read it, and it cannot be edited afterwards.')) return;
    const out = await action.run(() => storeDeskApi.replyToFeedback(org, store.storeId, entry, body));
    if (out) onSent(out.result);
  }
  return (
    <Drawer title={`Reply to ${entry.from}`} subtitle={entry.itemTitle ?? store.storeName} onClose={onClose}>
      <div className="space-y-4">
        <div className={`${card} space-y-2`}>
          <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500"><Rating rating={entry.rating} /> {fmtDate(entry.at)}</p>
          <p className="whitespace-pre-wrap break-words text-sm">{entry.text}</p>
        </div>
        <ReplyBox storeId={store.storeId} kind="feedback" label="Your public reply" value={text} onChange={setText} max={500} onSend={() => void send()} placeholder="Stay factual and polite: buyers read this before they buy." />
        <Notice error={action.error} />
        <PrimaryButton disabled={action.busy || body.length < 2} onClick={() => void send()}>{action.busy ? 'Posting…' : 'Post the reply'}</PrimaryButton>
      </div>
    </Drawer>
  );
}

function Received({ org, store, tick, onSent }: DeskProps & { tick: number; onSent: (m: string) => void }) {
  const may = useStoreMay();
  const [rating, setRating] = useState<RatingFilter>('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState<FeedbackEntry | null>(null);
  useEffect(() => { setPage(1); }, [rating]);
  const { data, error, loading } = useLoad(
    (signal) => storeDeskApi.feedback(org, store.storeId, { rating: rating || undefined, page, refresh: refresh > 0 }, signal), [org, store.storeId, rating, page, refresh, tick]);
  const items = data?.items ?? [];
  const s = data?.summary;
  const canReply = store.canEdit && may.answer;
  return (
    <div className="space-y-4">
      {s && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Feedback score" value={s.score?.toLocaleString() ?? '—'} />
          <Stat label="Positive" value={s.positivePercent != null ? `${s.positivePercent}%` : '—'} hint="Of positive and negative ratings" tone={s.positivePercent != null && s.positivePercent < 98 ? 'warn' : undefined} />
          <Stat label="Neutral" value={s.neutral?.toLocaleString() ?? '—'} />
          <Stat label="Negative" value={s.negative?.toLocaleString() ?? '—'} tone={s.negative ? 'bad' : undefined} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Choice label="Which ratings" value={rating} options={RATINGS} onChange={setRating} />
        <ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)}>
          {data && <span><strong className="tabular-nums">{data.total.toLocaleString()}</strong> in all</span>}
        </ReadLine>
      </div>
      <Notice error={error} />
      {loading && !data ? <p role="status" className="text-sm">Reading feedback from eBay…</p> : !items.length && !error ? <Empty title="No feedback of this kind" /> : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[52rem]">
            <thead><tr>{['Rating', 'Feedback', 'Item', 'From', 'When', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {items.map((f) => (
                <tr key={f.feedbackId} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={td}><Rating rating={f.rating} /></td>
                  <td className={td}><span className="block max-w-md break-words">{f.text}</span>{f.reply && <span className="mt-1 block max-w-md break-words text-xs text-emerald-700 dark:text-emerald-300">Our reply: {f.reply}</span>}</td>
                  <td className={td}><span className="block max-w-xs truncate"><ItemLink store={store} itemId={f.itemId}>{f.itemTitle ?? f.itemId ?? '—'}</ItemLink></span><span className="text-xs tabular-nums text-slate-500">{fmtMoney(f.price?.value, f.price?.currency)}</span></td>
                  <td className={td}>{f.from}{f.fromScore != null && <span className="block text-xs text-slate-500">Feedback {f.fromScore}</span>}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDate(f.at)}</td>
                  <td className={td}>{canReply && !f.reply && <button type="button" className={btn} onClick={() => setOpen(f)}><MessageSquareReply className="h-4 w-4" /> Reply</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.pages > 1 && (
        <div className="flex items-center gap-3 text-sm">
          <button type="button" className={btn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</button>
          <span>Page {page} of {data.pages}</span>
          <button type="button" className={btn} disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Older</button>
        </div>
      )}
      {open && <ReplyPanel org={org} store={store} entry={open} onClose={() => setOpen(null)} onSent={(m) => { setOpen(null); onSent(m); }} />}
    </div>
  );
}

function Owed({ org, store, onSent }: DeskProps & { onSent: (m: string) => void }) {
  const may = useStoreMay();
  const [refresh, setRefresh] = useState(0);
  const [text, setText] = useState(DEFAULT_THANKS);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [out, setOut] = useState<ManyResult | null>(null);
  const action = useAction();
  const { data, error, loading } = useLoad((signal) => storeDeskApi.awaitingFeedback(org, store.storeId, refresh > 0, signal), [org, store.storeId, refresh]);
  const items = data?.items ?? [];
  const key = (i: (typeof items)[number]) => `${i.itemId}:${i.transactionId ?? i.orderLineItemId ?? i.buyer}`;
  const all = items.length > 0 && items.every((i) => selected.has(key(i)));
  const canLeave = store.canEdit && may.answer;
  const chosen = items.filter((i) => selected.has(key(i))).slice(0, 25);
  async function leave() {
    const done = await action.run(() => storeDeskApi.leaveFeedback(org, store.storeId, chosen, text.trim()));
    if (done) { setOut(done); setSelected(new Set()); setRefresh((n) => n + 1); onSent(`Feedback left for ${done.left} buyer${done.left === 1 ? '' : 's'}`); }
  }
  return (
    <Section title="Buyers waiting for our feedback" actions={<ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)} />}>
      <Notice error={error || action.error} />
      <Results out={out} noun="buyer" />
      {loading && !data ? <p role="status" className="text-sm">Asking eBay…</p> : !items.length && !error ? <Empty title="Every buyer has our feedback">Sellers can only leave positive feedback; eBay can also do it automatically.</Empty> : (
        <>
          {canLeave && (
            <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
              <ReplyBox storeId={store.storeId} kind="feedback" label="Positive feedback for the chosen buyers" value={text} onChange={setText} max={500} />
              <PrimaryButton disabled={action.busy || !chosen.length || text.trim().length < 2} onClick={() => void leave()}><ThumbsUp className="h-4 w-4" /> {action.busy ? 'Sending…' : `Leave feedback for ${chosen.length} buyer${chosen.length === 1 ? '' : 's'}`}</PrimaryButton>
              {selected.size > 25 && <p className="text-xs text-slate-500">The first 25 are sent; choose the rest afterwards.</p>}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem]">
              <thead><tr>
                {canLeave && <th className={th}><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSelected(all ? new Set() : new Set(items.map(key)))} /></th>}
                {['Buyer', 'Item', 'Sold'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}
              </tr></thead>
              <tbody>
                {items.map((i) => (
                  <tr key={key(i)} className="border-t border-slate-200 dark:border-slate-800">
                    {canLeave && <td className={td}><input type="checkbox" aria-label={`Select ${i.buyer}`} checked={selected.has(key(i))} onChange={() => setSelected((cur) => { const next = new Set(cur); if (next.has(key(i))) next.delete(key(i)); else next.add(key(i)); return next; })} /></td>}
                    <td className={td}>{i.buyer}</td>
                    <td className={td}><span className="block max-w-md truncate"><ItemLink store={store} itemId={i.itemId}>{i.itemTitle ?? i.itemId}</ItemLink></span></td>
                    <td className={`${td} whitespace-nowrap`}>{fmtDate(i.endedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Section>
  );
}

export default function StoreFeedback({ org, store }: DeskProps) {
  const may = useStoreMay();
  const [sent, setSent] = useState('');
  const [tick, setTick] = useState(0);
  if (!may.buyers) return <NotAllowed what="read feedback" />;
  const done = (m: string) => { setSent(m); setTick((n) => n + 1); };
  return (
    <div className="space-y-4">
      <Notice message={sent} />
      <Received org={org} store={store} tick={tick} onSent={done} />
      <Owed org={org} store={store} onSent={done} />
      <DeskLog org={org} store={store} kind="buyers" tick={tick} />
    </div>
  );
}
