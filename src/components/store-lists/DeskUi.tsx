import { useId, useState, type ReactNode } from 'react';
import { RefreshCw, Star, Trash2 } from 'lucide-react';
import { Badge, Empty, Notice, Thumb, btn, card, field, fmtDate, td, th, useLoad } from '../stock/stockUi';
import { marketplace, type StoreListStore } from './storeListApi';
import { itemNumbers, storeDeskApi, useSavedReplies, type DeskListing, type DeskLogRow, type ManyResult } from './storeDeskApi';

/** Pieces shared by the Messages, Offers, Feedback, Sales and Money views. */

export type DeskProps = { org: string; store: StoreListStore };

const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

/** When the list was read from eBay, with a way to read it again now. */
export function ReadLine({ readAt, loading, onRefresh, children }: { readAt?: string | null; loading: boolean; onRefresh: () => void; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
      {children}
      <span>{readAt ? `Read from eBay at ${TIME.format(new Date(readAt))}` : loading ? 'Reading from eBay…' : ''}</span>
      <button type="button" className={btn} disabled={loading} onClick={onRefresh}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Read again</button>
    </div>
  );
}

/** A row of choices where exactly one is on. */
export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700">
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={`px-3 py-1.5 text-sm ${value === v ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'}`}>{text}</button>
      ))}
    </div>
  );
}

export function ItemLink({ store, itemId, children }: { store: Pick<StoreListStore, 'marketplaceId'>; itemId: string | null; children: ReactNode }) {
  if (!itemId) return <>{children}</>;
  return <a className="text-blue-700 hover:underline dark:text-blue-300" href={`https://${marketplace(store.marketplaceId).site}/itm/${itemId}`} target="_blank" rel="noreferrer">{children}</a>;
}

/**
 * A text box for something that is sent to a buyer: a counter, saved replies
 * that fill it in one click, and Ctrl+Enter to send.
 */
export function ReplyBox({ storeId, kind, label, value, onChange, max, onSend, placeholder }: {
  storeId: string; kind: 'message' | 'feedback'; label: string; value: string; onChange: (v: string) => void; max: number; onSend?: () => void; placeholder?: string;
}) {
  const id = useId();
  const saved = useSavedReplies(storeId, kind);
  const [managing, setManaging] = useState(false);
  const text = value.trim();
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      <textarea id={id} className={`${field} min-h-32`} maxLength={max} value={value} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (onSend && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSend(); } }} />
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <span className="tabular-nums">{value.length} of {max}</span>
        {onSend && <span>Ctrl+Enter sends</span>}
        <button type="button" className="underline disabled:no-underline disabled:opacity-50" disabled={!text || saved.replies.includes(text)} onClick={() => saved.save(text)}>Keep as a saved reply</button>
        {saved.replies.length > 0 && <button type="button" className="underline" onClick={() => setManaging((m) => !m)}>{managing ? 'Done' : 'Manage saved replies'}</button>}
      </div>
      {saved.replies.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Saved replies">
          {saved.replies.map((r) => (
            <li key={r} className="inline-flex items-center gap-1">
              <button type="button" title={r} className="max-w-[16rem] truncate rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 hover:border-blue-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200" onClick={() => onChange(r)}>{r}</button>
              {managing && <button type="button" aria-label="Remove this saved reply" className="text-slate-500 hover:text-red-600" onClick={() => saved.remove(r)}><Trash2 className="h-3.5 w-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Rating({ rating }: { rating: string }) {
  const tone = rating === 'Positive' ? 'green' : rating === 'Negative' ? 'red' : 'amber';
  return <Badge tone={tone}><Star className="mr-1 h-3 w-3" aria-hidden="true" />{rating}</Badge>;
}

/** What eBay said for each listing or buyer of a request sent for several. */
export function Results({ out, noun }: { out: ManyResult | null; noun: string }) {
  if (!out) return null;
  const refused = out.results.filter((r) => !r.ok);
  const done = out.results.length - refused.length;
  return (
    <div role="status" className={`${card} space-y-2 text-sm`}>
      <p className="font-medium">{done} {noun}{done === 1 ? '' : 's'} done{refused.length ? `, ${refused.length} refused by eBay` : ''}</p>
      {refused.length > 0 && <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-red-700 dark:text-red-300">{refused.map((r) => <li key={`${r.itemId}${r.buyer ?? ''}`}><strong>{r.buyer ?? r.itemId}</strong>: {r.result}</li>)}</ul>}
    </div>
  );
}

/** The listings something is about to be done with: chosen before, or typed as item numbers. */
export function ListingsInput({ chosen, value, onChange }: { chosen: DeskListing[]; value: string; onChange: (v: string) => void }) {
  const id = useId();
  if (chosen.length)
    return (
      <ul className="max-h-48 space-y-2 overflow-y-auto rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        {chosen.slice(0, 50).map((i) => <li key={i.itemId} className="flex items-center gap-3 text-sm"><Thumb src={i.imageUrl} alt="" /><span className="min-w-0"><span className="block truncate">{i.title ?? i.itemId}</span><span className="text-xs text-slate-500">{[i.sku, i.itemId].filter(Boolean).join(' · ')}</span></span></li>)}
        {chosen.length > 50 && <li className="text-xs text-slate-500">and {chosen.length - 50} more</li>}
      </ul>
    );
  const found = itemNumbers(value).length;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">eBay item numbers</label>
      <textarea id={id} className={`${field} min-h-24 font-mono text-xs`} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Paste item numbers or listing links, in any layout" />
      <p className="mt-1 text-xs text-slate-500">{found ? `${found} listing${found === 1 ? '' : 's'} found.` : 'Or tick listings in "Live on eBay" and choose the action there.'}</p>
    </div>
  );
}

const LOG_TONE = { running: 'blue', done: 'green', failed: 'red', unknown: 'amber' } as const;
const LOG_LABEL = { running: 'Sending', done: 'Done', failed: 'Refused', unknown: 'Not certain' } as const;
const words = (code: string) => { const s = code.replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };

/** What was sent to eBay from these views, by whom, and what eBay said. */
export function DeskLog({ org, store, kind, tick }: DeskProps & { kind: 'buyers' | 'promotions'; tick: number }) {
  const { data, error } = useLoad((signal) => storeDeskApi.log(org, store.storeId, kind, signal), [org, store.storeId, kind, tick]);
  const [open, setOpen] = useState(false);
  if (error) return <Notice error={error} />;
  if (!data?.length) return null;
  return (
    <section className="space-y-2">
      <button type="button" aria-expanded={open} className="text-sm font-medium text-blue-700 hover:underline dark:text-blue-300" onClick={() => setOpen((o) => !o)}>
        {open ? 'Hide' : 'Show'} what was sent from here ({data.length})
      </button>
      {open && (
        <div className={`${card} overflow-x-auto p-0`}>
          <table className="w-full min-w-[40rem]">
            <thead><tr>{['When', 'What', 'Result', 'By'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {data.map((r: DeskLogRow) => (
                <tr key={r.id} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={`${td} whitespace-nowrap`}>{fmtDate(r.createdAt)}</td>
                  <td className={td}>{words(r.action)}<span className="block text-xs text-slate-500">{r.subject}</span></td>
                  <td className={td}><Badge tone={LOG_TONE[r.status]}>{LOG_LABEL[r.status]}</Badge><span className="mt-1 block max-w-md text-xs text-slate-500">{r.result}</span></td>
                  <td className={td}>{r.by ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function NotAllowed({ what }: { what: string }) {
  return <Empty title={`Your account is not set up to ${what}`}>Ask an admin to give your role this right in Permissions.</Empty>;
}
