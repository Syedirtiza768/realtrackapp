import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchTableEditProgress,
  saveTableEdits,
  type PublishedListing,
} from '../../lib/publishedListingsApi';
import { editable, rebase, toRequest, toShown, type Drafts, type Shown } from './tableEdits';

const STORAGE = 'published-listings-drafts';
export type RowResult = { state: 'sending' | 'done' | 'failed'; message?: string };
type Kept = { drafts: Drafts; batchId: string | null };

function restore(): Kept {
  try {
    const kept = JSON.parse(sessionStorage.getItem(STORAGE) ?? '') as Kept;
    if (kept && typeof kept.drafts === 'object') return { drafts: kept.drafts ?? {}, batchId: kept.batchId ?? null };
  } catch {
    /* nothing kept */
  }
  return { drafts: {}, batchId: null };
}

/**
 * The unsaved changes of the Published Listings table, and what became of the
 * saved ones. Changes are kept while moving between pages and screens of this
 * browser tab, until they are saved or discarded.
 */
export function useTableEdits(organizationId: string | undefined, items: PublishedListing[]) {
  const [first] = useState(restore);
  const [drafts, setDrafts] = useState<Drafts>(first.drafts);
  const [batchId, setBatchId] = useState<string | null>(first.batchId);
  const [results, setResults] = useState<Record<string, RowResult>>({});
  /** eBay's values after a save, shown without re-sorting the table. */
  const [fresh, setFresh] = useState<Record<string, Partial<PublishedListing>>>({});
  const [left, setLeft] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** Rows met so far, so a selection can span pages. */
  const seen = useRef(new Map<string, Shown>());

  const rows = items.map((l) => (fresh[l.id] ? { ...l, ...fresh[l.id] } : l));
  for (const l of rows) if (editable(l)) seen.current.set(l.id, toShown(l));

  useEffect(() => {
    try {
      if (batchId || Object.keys(drafts).length) sessionStorage.setItem(STORAGE, JSON.stringify({ drafts, batchId }));
      else sessionStorage.removeItem(STORAGE);
    } catch {
      /* storage full: the changes stay in memory */
    }
  }, [drafts, batchId]);

  const unsaved = Object.keys(drafts).length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  // Follows a save until every row has its answer from eBay.
  useEffect(() => {
    if (!batchId || !organizationId) return;
    const controller = new AbortController();
    const settled = new Set<string>();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { rows: answers, open } = await fetchTableEditProgress(batchId, organizationId, controller.signal);
        if (controller.signal.aborted) return;
        const changed = answers.filter((r) => !settled.has(r.listingId) && (r.status === 'done' || r.status === 'failed'));
        for (const r of changed) settled.add(r.listingId);
        setResults((prev) => {
          const next = { ...prev };
          for (const r of answers)
            next[r.listingId] = r.status === 'done' || r.status === 'failed'
              ? { state: r.status, message: r.result ?? undefined }
              : { state: 'sending' };
          return next;
        });
        if (changed.length) {
          setFresh((prev) => {
            const next = { ...prev };
            for (const r of changed)
              if (r.title != null && r.quantity != null)
                next[r.listingId] = { title: r.title, price: r.price, quantityAvailable: r.quantity, ...(r.listingStatus ? { listingStatus: r.listingStatus } : {}) };
            return next;
          });
          setDrafts((prev) => {
            let next = { ...prev };
            for (const r of changed) {
              if (r.status === 'done') delete next[r.listingId];
              else if (r.title != null && r.quantity != null)
                next = rebase(next, r.listingId, { title: r.title, price: r.price == null ? null : Number(r.price), quantity: r.quantity });
            }
            return next;
          });
        }
        setError('');
        setLeft(open);
        if (!open) return setBatchId(null);
      } catch (e) {
        if (controller.signal.aborted) return;
        setError(`Could not read the progress; trying again. ${e instanceof Error ? e.message : ''}`.trim());
      }
      timer = setTimeout(poll, 2000);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [batchId, organizationId]);

  const save = useCallback(async (confirmLow: boolean) => {
    if (!organizationId) return false;
    setSaving(true);
    setError('');
    try {
      const out = await saveTableEdits(organizationId, Object.values(drafts).map((d) => toRequest(d, confirmLow)));
      setResults({
        ...Object.fromEntries(out.queued.map((id) => [id, { state: 'sending' as const }])),
        ...Object.fromEntries(out.refused.map((r) => [r.listingId, { state: 'failed' as const, message: r.reason }])),
      });
      setLeft(out.queued.length);
      setBatchId(out.queued.length ? out.batchId : null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The changes could not be sent');
      return false;
    } finally {
      setSaving(false);
    }
  }, [organizationId, drafts]);

  /** Takes new typed values; the answer to an earlier save no longer applies to those rows. */
  const edit = useCallback((next: Drafts) => {
    setDrafts(next);
    setResults((prev) => Object.fromEntries(Object.entries(prev).filter(([id, r]) => r.state === 'sending' || drafts[id] === next[id])));
  }, [drafts]);

  /** Drops the typed changes, for one row or all. */
  const discard = useCallback((id?: string) => {
    const drop = <T,>(all: Record<string, T>) => {
      if (!id) return {};
      const next = { ...all };
      delete next[id];
      return next;
    };
    setDrafts(drop);
    setResults(drop);
    setError('');
  }, []);

  /** Back to the plain table, which then reads the list again. */
  const reset = useCallback(() => {
    discard();
    setFresh({});
  }, [discard]);

  return { rows, seen: seen.current, drafts, edit, results, left, running: !!batchId, saving, error, save, discard, reset };
}
