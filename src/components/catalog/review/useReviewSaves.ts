import { useCallback, useEffect, useRef, useState } from 'react';
import { loadCurrent, loadReviewRows, saveCell, saveCells, saveMarks } from './reviewApi';
import type { EditField, ReviewRow, ReviewStatus } from './reviewModel';

export interface CellState {
  status: 'saving' | 'saved' | 'failed';
  /** What the reviewer typed, kept on screen until it is saved or dropped. */
  value: string;
  error?: string;
}

export interface Change {
  id: string;
  field: EditField;
  value: string;
}

export interface Conflict extends Change {
  theirs: string;
}

export const cellKey = (id: string, field: EditField) => `${id}:${field}`;

const BATCH = 50;

/**
 * The review list's rows and every write to them. Saves for one part run one
 * after another, so quick edits along a row do not trip the version check
 * against each other.
 */
export function useReviewSaves(queryString: string, reloadKey: number) {
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [cells, setCells] = useState<Record<string, CellState>>({});
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [undoStack, setUndoStack] = useState<Change[][]>([]);
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const byId = useRef(new Map<string, ReviewRow>());
  const queues = useRef(new Map<string, Promise<unknown>>());

  const patchRow = useCallback((id: string, patch: Partial<ReviewRow>) => {
    const row = byId.current.get(id);
    if (!row) return;
    const next = { ...row, ...patch };
    byId.current.set(id, next);
    setRows((list) => list.map((r) => (r.id === id ? next : r)));
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setLoadError(null);
    loadReviewRows(queryString, abort.signal)
      .then((list) => {
        byId.current = new Map(list.rows.map((r) => [r.id, r]));
        setRows(list.rows);
        setTotal(list.total);
        setLimit(list.limit);
        setLoadedAt((n) => n + 1);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (abort.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : 'Could not load the parts');
        setLoading(false);
      });
    return () => abort.abort();
  }, [queryString, reloadKey]);

  const setCell = useCallback((key: string, state: CellState | null) => {
    setCells((all) => {
      const next = { ...all };
      if (state) next[key] = state;
      else delete next[key];
      return next;
    });
  }, []);

  const enqueue = useCallback(<T,>(ids: string[], task: () => Promise<T>): Promise<T> => {
    const before = Promise.all(ids.map((id) => queues.current.get(id)));
    const run = before.then(task, task);
    const settled = run.catch(() => undefined);
    ids.forEach((id) => queues.current.set(id, settled));
    return run;
  }, []);

  const saved = useCallback(
    (change: Change, version: number) => {
      const key = cellKey(change.id, change.field);
      patchRow(change.id, {
        version,
        [change.field]: change.value,
        ...(change.field === 'categoryId' ? { categoryName: null } : {}),
      });
      setCell(key, { status: 'saved', value: change.value });
      window.setTimeout(() => {
        setCells((all) => {
          if (all[key]?.status !== 'saved') return all;
          const next = { ...all };
          delete next[key];
          return next;
        });
      }, 2000);
    },
    [patchRow, setCell],
  );

  const failed = useCallback(
    async (change: Change, error: string, conflict: boolean) => {
      setCell(cellKey(change.id, change.field), { status: 'failed', value: change.value, error });
      if (!conflict) return;
      try {
        const current = await loadCurrent(change.id);
        const theirs = String(current[change.field] ?? '');
        patchRow(change.id, current);
        setConflicts((list) => [
          ...list.filter((c) => c.id !== change.id || c.field !== change.field),
          { ...change, theirs },
        ]);
      } catch {
        /* the cell stays red with the typed value */
      }
    },
    [patchRow, setCell],
  );

  /** Saves a set of changes: one cell, a pasted column or a bulk change. */
  const apply = useCallback(
    async (changes: Change[], { undoable = true } = {}) => {
      const real = changes.filter((c) => {
        const row = byId.current.get(c.id);
        return row && String(row[c.field] ?? '') !== c.value;
      });
      changes.filter((c) => !real.includes(c)).forEach((c) => setCell(cellKey(c.id, c.field), null));
      if (!real.length) return;

      const before: Change[] = real.map((c) => ({
        ...c,
        value: String(byId.current.get(c.id)?.[c.field] ?? ''),
      }));
      const succeeded = new Set<Change>();
      real.forEach((c) => setCell(cellKey(c.id, c.field), { status: 'saving', value: c.value }));
      setNotice(null);

      if (real.length === 1) {
        const [change] = real;
        await enqueue([change.id], async () => {
          try {
            const version = byId.current.get(change.id)!.version;
            saved(change, await saveCell(change.id, version, change.field, change.value));
            succeeded.add(change);
          } catch (err) {
            await failed(
              change,
              err instanceof Error ? err.message : 'Save failed',
              (err as { status?: number }).status === 409,
            );
          }
        });
      } else {
        setProgress({ done: 0, of: real.length });
        for (let i = 0; i < real.length; i += BATCH) {
          const batch = real.slice(i, i + BATCH);
          await enqueue(
            batch.map((c) => c.id),
            async () => {
              try {
                const { results } = await saveCells(
                  batch.map((c) => ({ ...c, version: byId.current.get(c.id)!.version })),
                );
                for (const change of batch) {
                  const result = results.find((r) => r.id === change.id);
                  if (result?.ok) {
                    saved(change, result.version!);
                    succeeded.add(change);
                  } else {
                    await failed(change, result?.error ?? 'Save failed', result?.conflict === true);
                  }
                }
              } catch (err) {
                const message = err instanceof Error ? err.message : 'Save failed';
                for (const change of batch) await failed(change, message, false);
              }
            },
          );
          setProgress({ done: Math.min(i + BATCH, real.length), of: real.length });
        }
        setProgress(null);
        const lost = real.length - succeeded.size;
        setNotice(
          `Saved ${succeeded.size} of ${real.length}.${lost ? ` ${lost} not saved: their cells are red, hover for the reason.` : ''}`,
        );
      }

      if (undoable && succeeded.size) {
        const done = before.filter((_, i) => succeeded.has(real[i]));
        setUndoStack((stack) => [...stack.slice(-49), done]);
      }
    },
    [enqueue, saved, failed, setCell],
  );

  const undo = useCallback(() => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    // An empty price, quantity or category cannot be saved back.
    const restorable = last.filter((c) => c.value !== '' || !['price', 'quantity', 'categoryId', 'title', 'conditionId'].includes(c.field));
    setUndoStack((stack) => stack.slice(0, -1));
    if (restorable.length < last.length) {
      setNotice(`${last.length - restorable.length} could not be undone: the field was empty before.`);
    }
    void apply(restorable, { undoable: false });
  }, [undoStack, apply]);

  const mark = useCallback(
    async (ids: string[], status: ReviewStatus | null) => {
      const old = ids.map((id) => ({ id, status: byId.current.get(id)?.reviewStatus ?? null }));
      ids.forEach((id) =>
        patchRow(id, { reviewStatus: status, reviewedBy: status ? 'you' : null, reviewedAt: status ? new Date().toISOString() : null }),
      );
      try {
        for (let i = 0; i < ids.length; i += 1000) await saveMarks(ids.slice(i, i + 1000), status);
      } catch (err) {
        old.forEach((o) => patchRow(o.id, { reviewStatus: o.status }));
        setNotice(`Mark not saved: ${err instanceof Error ? err.message : 'request failed'}`);
      }
    },
    [patchRow],
  );

  const dropConflict = useCallback(
    (conflict: Conflict, keepMine: boolean) => {
      setConflicts((list) => list.filter((c) => c !== conflict));
      setCell(cellKey(conflict.id, conflict.field), null);
      if (keepMine) void apply([{ id: conflict.id, field: conflict.field, value: conflict.value }]);
    },
    [apply, setCell],
  );

  /** After the side panel saves, brings its row up to date. */
  const refreshRow = useCallback(
    async (id: string) => {
      try {
        patchRow(id, await loadCurrent(id));
      } catch {
        /* the next reload shows it */
      }
    },
    [patchRow],
  );

  const unsaved = Object.values(cells).filter((c) => c.status !== 'saved').length;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  return {
    rows,
    total,
    limit,
    loading,
    loadError,
    loadedAt,
    cells,
    conflicts,
    progress,
    notice,
    canUndo: undoStack.length > 0,
    apply,
    undo,
    mark,
    dropConflict,
    refreshRow,
  };
}
