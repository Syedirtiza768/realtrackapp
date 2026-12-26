import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { Badge, Drawer, Notice, PrimaryButton, btn, card, fmtDate, useAction, useLoad } from '../stock/stockUi';
import { ItemLink, ReplyBox } from './DeskUi';
import { inboxApi, type ReplyDraft } from './inboxApi';
import { storeDeskApi, type BuyerQuestion } from './storeDeskApi';
import type { StoreListStore } from './storeListApi';
import { currentWorkspace } from './storeWorkspace';

const TOPIC: Record<string, string> = {
  fit: 'Size and fit', item_details: 'About the item', availability: 'Availability', price: 'Price', shipping: 'Shipping',
  order_status: 'Order status', return: 'Return', refund: 'Refund', cancellation: 'Cancellation', address_change: 'Address change',
  authenticity: 'Authenticity', complaint: 'Complaint', other: 'Other',
};

/** Always answered by a person, so asking again changes nothing. */
const PERSON = new Set(['return', 'refund', 'cancellation', 'address_change', 'authenticity', 'complaint']);

/** What was written before this question, both sides. Only Fashion's route has it. */
function Earlier({ org, storeId, messageId, days }: { org: string; storeId: string; messageId: string; days: number }) {
  const { data, error, loading } = useLoad((signal) => inboxApi.conversation(org, storeId, messageId, days, signal), [org, storeId, messageId, days]);
  if (loading) return <p role="status" className="text-xs text-slate-500">Reading earlier messages…</p>;
  if (error) return <p className="text-xs text-slate-500">Earlier messages could not be read: {error}</p>;
  if (!data?.items.length) return null;
  return (
    <details className={card} open={data.items.length <= 3}>
      <summary className="cursor-pointer text-sm font-medium">Earlier messages ({data.items.length})</summary>
      <ol className="mt-3 space-y-3">
        {data.items.map((p, i) => (
          <li key={i} className={`border-l-2 pl-3 ${p.from === 'us' ? 'border-emerald-500' : 'border-slate-300 dark:border-slate-600'}`}>
            <p className="text-xs font-medium text-slate-500">{p.from === 'us' ? 'We wrote' : 'Buyer wrote'}</p>
            <p className="whitespace-pre-wrap break-words text-sm">{p.text}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** What Claude made of the question: a draft to check, or why a person answers. */
function DraftNote({ draft, busy, error, unused, onUse, onAgain }: {
  draft: ReplyDraft | null; busy: boolean; error: string; unused: boolean; onUse: () => void; onAgain: () => void;
}) {
  return (
    <section aria-label="Claude's draft" className={`${card} space-y-2 text-sm`}>
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-300" aria-hidden="true" />
        <strong role="status">{busy ? 'Claude is writing a draft…' : error ? 'No draft' : draft?.body ? 'Draft by Claude: check it before you send it' : draft ? 'Please answer this one yourself' : 'No draft yet'}</strong>
        {draft && !busy && <Badge tone={draft.needsPerson ? 'amber' : 'violet'}>{TOPIC[draft.topic] ?? draft.topic}</Badge>}
      </div>
      {!busy && error && <p>{error}</p>}
      {!busy && draft && (
        <>
          {draft.reason && <p>{draft.reason}</p>}
          {draft.missing && <p><span className="font-medium">Not known to Omni:</span> {draft.missing}</p>}
          {draft.checkNumbers.length > 0 && <p className="text-amber-800 dark:text-amber-300"><span className="font-medium">Check these numbers,</span> they are not in the listing or the order: {draft.checkNumbers.join(', ')}</p>}
          {draft.translation && <details><summary className="cursor-pointer text-blue-700 dark:text-blue-300">In English</summary><p className="mt-1 whitespace-pre-wrap break-words">{draft.translation}</p></details>}
        </>
      )}
      {!busy && (
        <div className="flex flex-wrap gap-2">
          {unused && <button type="button" className={btn} onClick={onUse}>Put the draft in the box</button>}
          {!(draft && PERSON.has(draft.topic)) && <button type="button" className={btn} onClick={onAgain}>{draft || error ? 'Draft again' : 'Write a draft'}</button>}
        </div>
      )}
    </section>
  );
}

/** One buyer question: what was asked, what was said before, and the answer. */
export default function QuestionPanel({ org, store, q, days, canAnswer, drafts = false, answered = q.status === 'Answered', note, onClose, onSent }: {
  org: string; store: Pick<StoreListStore, 'storeId' | 'storeName' | 'marketplaceId'>; q: BuyerQuestion; days: number; canAnswer: boolean;
  /** Reply drafts are switched on for this store. */
  drafts?: boolean; answered?: boolean; note?: ReactNode; onClose: () => void; onSent: (message: string) => void;
}) {
  const [body, setBody] = useState('');
  const [showOnListing, setShowOnListing] = useState(false);
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState('');
  const action = useAction();
  const text = body.trim();
  const offered = useRef('');
  const wanted = useRef(0);

  const write = useCallback(async (again: boolean) => {
    const mine = ++wanted.current;
    setDrafting(true);
    setDraftError('');
    try {
      const made = await inboxApi.draft(org, store.storeId, q.messageId, days, again);
      if (mine !== wanted.current) return;
      setDraft(made);
      // Never over something the person typed.
      const before = offered.current;
      setBody((cur) => (made.body && (!cur.trim() || cur === before) ? made.body : cur));
      if (made.body) offered.current = made.body;
    } catch (err) {
      if (mine === wanted.current) setDraftError(err instanceof Error ? err.message : 'There is no draft.');
    } finally {
      if (mine === wanted.current) setDrafting(false);
    }
  }, [org, store.storeId, q.messageId, days]);
  const start = drafts && canAnswer && !answered;
  useEffect(() => {
    if (start) void write(false);
    return () => { wanted.current += 1; };
  }, [start, write]);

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
        {note}
        {currentWorkspace() === 'fashion' && <Earlier org={org} storeId={store.storeId} messageId={q.messageId} days={days} />}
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
            {drafts && <DraftNote draft={draft} busy={drafting} error={draftError} unused={!!draft?.body && body !== draft.body} onAgain={() => void write(Boolean(draft))}
              onUse={() => { if (draft?.body && (!text || window.confirm('Replace what is in the box with the draft?'))) { setBody(draft.body); offered.current = draft.body; } }} />}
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
