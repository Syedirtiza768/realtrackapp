import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Loader2, X } from 'lucide-react';
import {
  downloadPipelineSheet,
  getSheetProgress,
  prepareSheet,
  type SheetFilter,
  type SheetProgress,
} from '../../lib/photoListingsApi';
import { lastDays, type SyncDateRange } from './syncDateRange';

/** More folders than this are only read after a yes: it takes long and costs money. */
const ASK_ABOVE = 1000;
const POLL_MS = 4000;

const BAR =
  'border-b border-blue-200 bg-blue-50 px-6 py-2 text-sm text-slate-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-slate-200';
const BUTTON =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600';

/** Shown instead when no dates, or more than two days, are picked. */
export function ChooseSheetDays({
  onPick,
  onClose,
}: {
  onPick: (range: SyncDateRange) => void;
  onClose: () => void;
}) {
  return (
    <div role="status" className={`${BAR} flex flex-wrap items-center gap-3`}>
      <span className="min-w-0 basis-full sm:flex-1 sm:basis-0">
        A pipeline sheet covers one or two sync dates. Choose them here, or set From and To below.
      </span>
      <button className={BUTTON} onClick={() => onPick(lastDays(1))}>Today</button>
      <button className={BUTTON} onClick={() => onPick(lastDays(1, 1))}>Yesterday</button>
      <button className={BUTTON} onClick={() => onPick(lastDays(2))}>Both</button>
      <button onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

/**
 * Makes the pipeline sheet: first the server reads the photos and looks the
 * parts up on eBay, then the sheet downloads by itself. Mounted by the button.
 */
export default function PipelineSheetBar({
  filter,
  days,
  onClose,
}: {
  filter: SheetFilter;
  /** The sync dates in words. */
  days: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<'checking' | 'asking' | 'preparing' | 'downloading' | 'done'>('checking');
  const [progress, setProgress] = useState<SheetProgress | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const alive = useRef(true);
  // The folders the button was pressed for, whatever the page shows by now.
  const wanted = useRef(filter);
  const [of] = useState(filter.q ? `${days}, search "${filter.q}"` : days);

  const fail = (err: unknown) => {
    if (alive.current) setError(err instanceof Error ? err.message : 'Something went wrong');
  };

  const download = async () => {
    setState('downloading');
    try {
      await downloadPipelineSheet(wanted.current);
      void queryClient.invalidateQueries({ queryKey: ['image-drive-sheet-ready'] });
      if (alive.current) setState('done');
    } catch (err) {
      fail(err);
    }
  };

  const prepare = async () => {
    setState('preparing');
    try {
      const first = await prepareSheet(wanted.current);
      if (!alive.current) return;
      setProgress(first);
      setTotal(first.waiting);
      if (!first.waiting) await download();
    } catch (err) {
      fail(err);
    }
  };

  useEffect(() => {
    alive.current = true;
    getSheetProgress(wanted.current)
      .then((now) => {
        if (!alive.current) return;
        setProgress(now);
        if (now.waiting > ASK_ABOVE) setState('asking');
        else void prepare();
      })
      .catch(fail);
    return () => {
      alive.current = false;
    };
    // Once per press of the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (state !== 'preparing' || !progress?.waiting) return;
    const timer = window.setTimeout(() => {
      getSheetProgress(wanted.current)
        .then((now) => {
          if (!alive.current) return;
          setProgress(now);
          setError(null);
          if (!now.waiting) void download();
        })
        // A missed answer is no reason to stop; the next one tells.
        .catch(() => alive.current && setProgress((p) => p && { ...p }));
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [state, progress]);

  const ready = Math.max(0, total - (progress?.waiting ?? 0));
  const text = error
    ? `Could not make the sheet: ${error}`
    : state === 'checking'
      ? `Checking which photos of ${of} were read already`
      : state === 'asking'
        ? `${progress!.waiting.toLocaleString()} folders of ${of} were never read. Reading them takes about ${duration(progress!.minutes)} and costs about $${progress!.cost.toFixed(2)}.`
        : state === 'preparing'
          ? `Reading photos of ${of} and looking parts up on eBay: ${ready.toLocaleString()} of ${total.toLocaleString()} folders${progress?.minutes ? `, about ${duration(progress.minutes)} left` : ''}. The sheet downloads by itself.`
          : state === 'downloading'
            ? `Making the sheet of ${of}`
            : progress?.folders === 0
              ? `No photos were synced on ${of}, so the sheet is empty.`
              : `Sheet of ${of} downloaded: ${progress?.folders.toLocaleString() ?? ''} ${progress?.folders === 1 ? 'folder' : 'folders'}. Check it, complete it and upload it in the Pipeline.`;
  const notes = [
    progress?.problem,
    progress && !progress.searching && "Today's eBay searches are used up: prices, categories and vehicles stay thinner until tomorrow.",
    progress?.failed && `${progress.failed} ${progress.failed === 1 ? 'folder' : 'folders'} could not be read.`,
  ].filter(Boolean);

  return (
    <div role="status" className={BAR}>
      <div className="flex flex-wrap items-center gap-3">
        {!error && ['checking', 'preparing', 'downloading'].includes(state) && (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
        )}
        <span className={`min-w-0 basis-full sm:flex-1 sm:basis-0 ${error ? 'text-red-600 dark:text-red-400' : ''}`}>{text}</span>
        {state === 'asking' && !error && (
          <button className={BUTTON} onClick={() => void prepare()}>
            Read them all
          </button>
        )}
        {(state === 'asking' || state === 'preparing') && (
          <button className={BUTTON} onClick={() => void download()}>
            <Download className="h-3.5 w-3.5" />
            Download as it is now
          </button>
        )}
        <button onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
          <X className="h-4 w-4" />
        </button>
      </div>
      {state === 'preparing' && total > 0 && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-blue-100 dark:bg-blue-900/50">
          <div className="h-full bg-blue-600 transition-all" style={{ width: `${(ready / total) * 100}%` }} />
        </div>
      )}
      {notes.length > 0 && <p className="mt-1 text-amber-700 dark:text-amber-400">{notes.join(' ')}</p>}
    </div>
  );
}

const duration = (minutes: number) =>
  minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`;
