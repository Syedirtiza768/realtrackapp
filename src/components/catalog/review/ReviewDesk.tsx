/**
 * Review list: every part that matches the Catalog filters in one scrolling
 * list, edited in place. Only the rows on screen are drawn.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Flag as FlagIcon, ImageOff, Loader2, PanelRightOpen, Undo2 } from 'lucide-react';
import type { SearchItem, SearchQuery } from '../../../types/search';
import CatalogInventoryDetailModal from '../CatalogInventoryDetailModal';
import OptimizedImage from '../../ui/OptimizedImage';
import { reviewQueryString } from './reviewApi';
import {
  COLUMNS,
  CONDITION_OPTIONS,
  FLAG_LABELS,
  TITLE_MAX,
  cleanValue,
  conditionLabel,
  flagsOf,
  matchesView,
  type EditField,
  type Flag,
  type ReviewRow,
  type RowView,
} from './reviewModel';
import { cellKey, useReviewSaves, type Change } from './useReviewSaves';

const ROW_HEIGHT = 44;
const OVERSCAN = 12;
/** Width of the fixed columns: tick box, open button, photo, SKU, checks. */
const LEAD_WIDTH = 36 + 36 + 48 + 130;
const TRAIL_WIDTH = 150;
const GRID = `36px 36px 48px 130px ${COLUMNS.map((c) => `${c.width}px`).join(' ')} ${TRAIL_WIDTH}px`;
const GRID_WIDTH = LEAD_WIDTH + TRAIL_WIDTH + COLUMNS.reduce((sum, c) => sum + c.width, 0);

type BulkKind = 'price_percent' | EditField;

const BULK_KINDS: Array<[BulkKind, string]> = [
  ['price_percent', 'Change price by %'],
  ['price', 'Set price'],
  ['quantity', 'Set quantity'],
  ['conditionId', 'Set condition'],
  ['brand', 'Set brand'],
  ['partType', 'Set part type'],
  ['categoryId', 'Set eBay category'],
  ['location', 'Set location'],
];

interface Props {
  query: SearchQuery;
  /** Bumped by the page's Refresh button. */
  reloadKey: number;
  canEdit: boolean;
  /** `catalog.update`: brand, part numbers and part type. */
  canEditShared: boolean;
}

const input =
  'h-8 w-full rounded border border-blue-500 bg-white px-1.5 text-xs text-slate-900 outline-none dark:bg-slate-900 dark:text-slate-100';
const button =
  'inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800';

export default function ReviewDesk({ query, reloadKey, canEdit, canEditShared }: Props) {
  const queryString = reviewQueryString(query);
  const list = useReviewSaves(queryString, reloadKey);
  const { rows, cells, apply, mark } = list;

  const [view, setView] = useState<RowView>('all');
  const [editing, setEditing] = useState<{ id: string; field: EditField } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [bulkKind, setBulkKind] = useState<BulkKind>('price_percent');
  const [bulkValue, setBulkValue] = useState('');
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const scroller = useRef<HTMLDivElement>(null);
  const scrollKey = `review-scroll:${queryString}`;

  // The rows shown are fixed when the view is chosen, so a part does not jump
  // away while it is being fixed.
  const visibleIds = useMemo(
    () => rows.filter((r) => matchesView(r, view)).map((r) => r.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, list.loadedAt],
  );
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const visible = useMemo(
    () => visibleIds.map((id) => byId.get(id)).filter((r): r is ReviewRow => !!r),
    [visibleIds, byId],
  );

  const counts = useMemo(() => {
    let reviewed = 0;
    let followUp = 0;
    let attention = 0;
    for (const row of rows) {
      if (row.reviewStatus === 'reviewed') reviewed += 1;
      if (row.reviewStatus === 'follow_up') followUp += 1;
      if (flagsOf(row).length) attention += 1;
    }
    return { reviewed, followUp, attention };
  }, [rows]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep the reviewer's place across a reload.
  useEffect(() => {
    if (!list.loadedAt || !scroller.current) return;
    const saved = Number(sessionStorage.getItem(scrollKey) ?? 0);
    scroller.current.scrollTop = saved;
    setScrollTop(saved);
    setSelected(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.loadedAt]);

  const onScroll = () => {
    const top = scroller.current?.scrollTop ?? 0;
    setScrollTop(top);
    sessionStorage.setItem(scrollKey, String(top));
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(visible.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);

  // The row being edited stays drawn when scrolled away, so typing is not lost.
  const drawn = Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i);
  const editingIndex = editing ? visibleIds.indexOf(editing.id) : -1;
  if (editingIndex >= 0 && (editingIndex < first || editingIndex >= last)) drawn.push(editingIndex);

  const canEditField = useCallback(
    (field: EditField) => canEdit && (canEditShared || !COLUMNS.find((c) => c.field === field)?.shared),
    [canEdit, canEditShared],
  );

  const showRow = (index: number) => {
    const el = scroller.current;
    if (!el) return;
    const top = index * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT * 2 > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT * 2 - el.clientHeight;
  };

  /** Moves the editor one row down, or one editable cell along the row. */
  const move = (row: ReviewRow, field: EditField, direction: 'down' | 'right' | 'left') => {
    let index = visible.findIndex((r) => r.id === row.id);
    if (direction === 'down') {
      const next = visible[index + 1];
      if (next) {
        showRow(index + 1);
        setEditing({ id: next.id, field });
      } else setEditing(null);
      return;
    }
    const fields = COLUMNS.map((c) => c.field).filter(canEditField);
    let at = fields.indexOf(field) + (direction === 'right' ? 1 : -1);
    if (at >= fields.length) [at, index] = [0, index + 1];
    if (at < 0) [at, index] = [fields.length - 1, index - 1];
    const next = visible[index];
    if (next) showRow(index);
    setEditing(next ? { id: next.id, field: fields[at] } : null);
  };

  const commit = (row: ReviewRow, field: EditField, raw: string) => {
    const untouched = raw === String(row[field] ?? '') && !cells[cellKey(row.id, field)];
    if (untouched) return true;
    const result = cleanValue(field, raw);
    if ('error' in result) {
      window.alert(result.error);
      return false;
    }
    void apply([{ id: row.id, field, value: result.value }]);
    return true;
  };

  /** A copied spreadsheet column fills the cells below the one being edited. */
  const pasteColumn = (row: ReviewRow, field: EditField, text: string) => {
    const lines = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((l) => l.split('\t')[0]);
    const start = visible.findIndex((r) => r.id === row.id);
    const targets = visible.slice(start, start + lines.length);
    const changes: Change[] = [];
    const errors: string[] = [];
    targets.forEach((target, i) => {
      const result = cleanValue(field, lines[i]);
      if ('error' in result) errors.push(`${target.sku ?? 'row'}: ${result.error}`);
      else changes.push({ id: target.id, field, value: result.value });
    });
    const label = COLUMNS.find((c) => c.field === field)?.label;
    const skipped = errors.length ? `\n${errors.length} line(s) will be skipped, e.g. ${errors[0]}` : '';
    if (window.confirm(`Fill ${label} on ${changes.length} part(s), starting at ${row.sku ?? 'this row'}?${skipped}`)) {
      setEditing(null);
      void apply(changes);
    }
  };

  const applyBulk = () => {
    const targets = rows.filter((r) => selected.has(r.id));
    const label = BULK_KINDS.find(([k]) => k === bulkKind)![1];
    let changes: Change[];
    let note = '';
    if (bulkKind === 'price_percent') {
      const percent = Number(bulkValue);
      if (!Number.isFinite(percent) || percent === 0 || percent <= -100 || percent > 500) {
        setBulkError('Enter a percentage such as 10 or -5');
        return;
      }
      changes = targets.flatMap((r) => {
        const price = Number(String(r.price ?? '').replace(',', '.'));
        return price > 0 ? [{ id: r.id, field: 'price' as const, value: (price * (1 + percent / 100)).toFixed(2) }] : [];
      });
      if (changes.length < targets.length) note = `\n${targets.length - changes.length} part(s) have no price and will be skipped.`;
    } else {
      const result = cleanValue(bulkKind, bulkValue);
      if ('error' in result) {
        setBulkError(result.error);
        return;
      }
      changes = targets.map((r) => ({ id: r.id, field: bulkKind, value: result.value }));
    }
    setBulkError(null);
    const example = changes[0];
    const from = example ? byId.get(example.id) : undefined;
    const shown = (field: EditField, v: unknown) => (field === 'conditionId' ? conditionLabel(String(v ?? '')) : String(v ?? '')) || '(empty)';
    const preview = from ? `\nFor example ${from.sku}: ${shown(example.field, from[example.field])} → ${shown(example.field, example.value)}` : '';
    if (window.confirm(`${label} on ${changes.length} part(s)?${preview}${note}`)) void apply(changes);
  };

  const toggle = (id: string) =>
    setSelected((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allSelected = visible.length > 0 && visible.every((r) => selected.has(r.id));

  const openIndex = openId ? visible.findIndex((r) => r.id === openId) : -1;
  const openRow = openId ? byId.get(openId) : undefined;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
        <select
          value={view}
          onChange={(e) => {
            setView(e.target.value as RowView);
            setSelected(new Set());
            if (scroller.current) scroller.current.scrollTop = 0;
          }}
          aria-label="Show"
          className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="all">All parts ({rows.length.toLocaleString()})</option>
          <option value="attention">Needs attention ({counts.attention.toLocaleString()})</option>
          <option value="unreviewed">Not reviewed ({(rows.length - counts.reviewed - counts.followUp).toLocaleString()})</option>
          <option value="follow_up">Needs follow-up ({counts.followUp.toLocaleString()})</option>
          <option value="reviewed">Reviewed ({counts.reviewed.toLocaleString()})</option>
          {(Object.keys(FLAG_LABELS) as Flag[]).map((flag) => (
            <option key={flag} value={flag}>
              {FLAG_LABELS[flag]}
            </option>
          ))}
        </select>
        <span role="status">
          {list.loading ? (
            <span className="inline-flex items-center gap-1">
              <Loader2 size={12} className="animate-spin" /> Loading parts…
            </span>
          ) : (
            <>
              {visible.length.toLocaleString()} shown · {counts.reviewed.toLocaleString()} of {rows.length.toLocaleString()} reviewed
            </>
          )}
        </span>
        {list.progress && (
          <span role="status">
            Saving {list.progress.done} of {list.progress.of}…
          </span>
        )}
        <button type="button" className={button} disabled={!list.canUndo || !!list.progress} onClick={list.undo}>
          <Undo2 size={12} /> Undo
        </button>
        <span className="text-slate-500 dark:text-slate-400"><strong>Click any box to edit it.</strong> Enter saves and moves down · Tab moves right · Esc cancels · changes are not sent to eBay</span>
      </div>

      {selected.size > 0 && canEdit && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-slate-700 dark:border-blue-900 dark:bg-blue-950/30 dark:text-slate-200">
          <strong>{selected.size.toLocaleString()} selected</strong>
          <select
            value={bulkKind}
            aria-label="Bulk change"
            onChange={(e) => {
              setBulkKind(e.target.value as BulkKind);
              setBulkValue('');
              setBulkError(null);
            }}
            className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
          >
            {BULK_KINDS.filter(([k]) => k === 'price_percent' || canEditField(k)).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          {bulkKind === 'conditionId' ? (
            <select value={bulkValue} aria-label="New value" onChange={(e) => setBulkValue(e.target.value)} className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900">
              <option value="">Choose…</option>
              {CONDITION_OPTIONS.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          ) : (
            <input value={bulkValue} aria-label="New value" onChange={(e) => setBulkValue(e.target.value)} className="w-40 rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900" />
          )}
          <button type="button" className={button} disabled={!!list.progress || bulkValue === ''} onClick={applyBulk}>
            Apply
          </button>
          {bulkError && <span role="alert" className="text-red-600">{bulkError}</span>}
          <span className="mx-1 text-slate-300">|</span>
          <button type="button" className={button} onClick={() => void mark([...selected], 'reviewed')}>
            <Check size={12} /> Mark reviewed
          </button>
          <button type="button" className={button} onClick={() => void mark([...selected], 'follow_up')}>
            <FlagIcon size={12} /> Needs follow-up
          </button>
          <button type="button" className={button} onClick={() => void mark([...selected], null)}>
            Clear mark
          </button>
          <button type="button" className={button} onClick={() => setSelected(new Set())}>
            Deselect
          </button>
        </div>
      )}

      {list.loadError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          Could not load the parts: {list.loadError}
        </p>
      )}
      {!list.loading && list.total > rows.length && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          Showing the first {list.limit.toLocaleString()} of {list.total.toLocaleString()} parts. Narrow the filters to see the rest.
        </p>
      )}
      {list.notice && (
        <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900">
          {list.notice}
        </p>
      )}
      {list.conflicts.map((c) => (
        <div key={cellKey(c.id, c.field)} role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <span>
            <strong>{byId.get(c.id)?.sku}</strong> changed while you were editing. {COLUMNS.find((col) => col.field === c.field)?.label}: theirs “{c.theirs || '(empty)'}”, yours “{c.value}”.
          </span>
          <button type="button" className={button} onClick={() => list.dropConflict(c, true)}>
            Keep mine
          </button>
          <button type="button" className={button} onClick={() => list.dropConflict(c, false)}>
            Use theirs
          </button>
        </div>
      ))}

      <div
        ref={scroller}
        onScroll={onScroll}
        className="h-[calc(100vh-230px)] min-h-[420px] overflow-auto rounded-xl border border-slate-200 bg-white text-xs dark:border-slate-800 dark:bg-slate-900/40"
      >
        <div style={{ width: GRID_WIDTH }}>
          <div
            className="sticky top-0 z-20 grid h-9 items-center border-b border-slate-200 bg-slate-50 font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
            style={{ gridTemplateColumns: GRID }}
          >
            <span className="text-center">
              <input
                type="checkbox"
                aria-label="Select all shown"
                checked={allSelected}
                onChange={() => setSelected(allSelected ? new Set() : new Set(visible.map((r) => r.id)))}
              />
            </span>
            <span />
            <span />
            <span className="px-1.5">SKU</span>
            {COLUMNS.map((c) => (
              <span key={c.field} className="truncate px-1.5">
                {c.label}
              </span>
            ))}
            <span className="px-1.5">Checks</span>
          </div>

          <div style={{ height: visible.length * ROW_HEIGHT, position: 'relative' }}>
            {drawn.map((index) => {
              const row = visible[index];
              const flags = flagsOf(row);
              return (
                <div
                  key={row.id}
                  data-sku={row.sku ?? ''}
                  className={`absolute grid w-full items-center border-b border-slate-100 dark:border-slate-800/70 ${
                    row.reviewStatus === 'reviewed'
                      ? 'bg-emerald-50/60 dark:bg-emerald-950/20'
                      : row.reviewStatus === 'follow_up'
                        ? 'bg-amber-50/70 dark:bg-amber-950/20'
                        : ''
                  }`}
                  style={{ gridTemplateColumns: GRID, height: ROW_HEIGHT, top: index * ROW_HEIGHT }}
                >
                  <span className="text-center">
                    <input type="checkbox" aria-label={`Select ${row.sku ?? 'part'}`} checked={selected.has(row.id)} onChange={() => toggle(row.id)} />
                  </span>
                  <button type="button" title="Photos, description and fitment" aria-label={`Open ${row.sku ?? 'part'}`} onClick={() => setOpenId(row.id)} className="mx-auto rounded p-1 text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40">
                    <PanelRightOpen size={15} />
                  </button>
                  <button type="button" aria-label={`Photos of ${row.sku ?? 'part'}`} onClick={() => setOpenId(row.id)} className="mx-auto flex h-9 w-9 items-center justify-center overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
                    <OptimizedImage src={row.photo} alt="" variant="thumb" className="h-9 w-9" fallback={<ImageOff size={14} className="text-slate-400" />} />
                  </button>
                  <span className="min-w-0 px-1.5">
                    <span className="block truncate font-mono text-slate-700 dark:text-slate-200" title={row.sku ?? ''}>
                      {row.sku}
                    </span>
                    <span className="block truncate text-[10px] text-slate-400">
                      {[row.catalogStatus === 'published' ? 'Published' : null, row.marketplaces?.join(' ')].filter(Boolean).join(' · ')}
                    </span>
                  </span>

                  {COLUMNS.map(({ field }) => {
                    const state = cells[cellKey(row.id, field)];
                    const value = state && state.status !== 'saved' ? state.value : String(row[field] ?? '');
                    const isEditing = editing?.id === row.id && editing.field === field;
                    if (isEditing) {
                      return (
                        <CellEditor
                          key={field}
                          field={field}
                          initial={value}
                          onCommit={(raw) => commit(row, field, raw)}
                          onMove={(direction) => move(row, field, direction)}
                          onClose={() => setEditing((cur) => (cur?.id === row.id && cur.field === field ? null : cur))}
                          onPasteColumn={(text) => pasteColumn(row, field, text)}
                        />
                      );
                    }
                    const editable = canEditField(field);
                    return (
                      <button
                        key={field}
                        type="button"
                        data-field={field}
                        disabled={!editable}
                        onClick={() => setEditing({ id: row.id, field })}
                        title={state?.error ?? (field === 'categoryId' ? (row.categoryName ?? value) : value)}
                        className={`mx-0.5 h-8 truncate rounded border px-1 text-left ${editable ? 'cursor-text border-slate-200 hover:border-blue-500 hover:bg-blue-50 dark:border-slate-700 dark:hover:bg-blue-950/40' : 'cursor-default border-transparent text-slate-400'} ${
                          state?.status === 'failed'
                            ? 'bg-red-50 text-red-700 ring-1 ring-red-400 dark:bg-red-950/40 dark:text-red-300'
                            : state?.status === 'saving'
                              ? 'animate-pulse bg-blue-50 dark:bg-blue-950/40'
                              : state?.status === 'saved'
                                ? 'bg-emerald-100 dark:bg-emerald-900/40'
                                : 'text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {field === 'conditionId' ? conditionLabel(value) : value || <span className="text-slate-300 dark:text-slate-600">—</span>}
                      </button>
                    );
                  })}

                  <span className="flex min-w-0 items-center gap-1 px-1.5">
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          aria-pressed={row.reviewStatus === 'reviewed'}
                          aria-label="Reviewed"
                          title={row.reviewStatus === 'reviewed' ? `Reviewed by ${row.reviewedBy ?? 'someone'}, ${row.reviewedAt ? new Date(row.reviewedAt).toLocaleString() : ''}` : 'Mark reviewed'}
                          onClick={() => void mark([row.id], row.reviewStatus === 'reviewed' ? null : 'reviewed')}
                          className={`rounded p-1 ${row.reviewStatus === 'reviewed' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                        >
                          <Check size={13} />
                        </button>
                        <button
                          type="button"
                          aria-pressed={row.reviewStatus === 'follow_up'}
                          aria-label="Needs follow-up"
                          title={row.reviewStatus === 'follow_up' ? `Marked by ${row.reviewedBy ?? 'someone'}` : 'Needs follow-up'}
                          onClick={() => void mark([row.id], row.reviewStatus === 'follow_up' ? null : 'follow_up')}
                          className={`rounded p-1 ${row.reviewStatus === 'follow_up' ? 'bg-amber-500 text-white' : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                        >
                          <FlagIcon size={13} />
                        </button>
                      </>
                    )}
                    {flags.length > 0 && (
                      <span className="truncate rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-300" title={flags.map((f) => FLAG_LABELS[f]).join(', ')}>
                        {flags.length === 1 ? FLAG_LABELS[flags[0]] : `${flags.length} issues`}
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          {!list.loading && visible.length === 0 && <p className="p-6 text-center text-slate-400">No parts to show.</p>}
        </div>
      </div>

      {openRow && (
        <CatalogInventoryDetailModal
          key={openRow.id}
          id={openRow.id}
          searchItem={{ id: openRow.id, customLabelSku: openRow.sku, title: openRow.title, catalogStatus: openRow.catalogStatus } as SearchItem}
          onClose={() => setOpenId(null)}
          onSaved={() => void list.refreshRow(openRow.id)}
          step={{
            label: openIndex >= 0 ? `${openIndex + 1} of ${visible.length}` : '',
            onPrevious: openIndex > 0 ? () => setOpenId(visible[openIndex - 1].id) : undefined,
            onNext: openIndex >= 0 && openIndex < visible.length - 1 ? () => setOpenId(visible[openIndex + 1].id) : undefined,
          }}
        />
      )}
    </div>
  );
}

function CellEditor({
  field,
  initial,
  onCommit,
  onMove,
  onClose,
  onPasteColumn,
}: {
  field: EditField;
  initial: string;
  /** False when the value cannot be saved, so the editor stays open. */
  onCommit: (value: string) => boolean;
  onMove: (direction: 'down' | 'right' | 'left') => void;
  onClose: () => void;
  onPasteColumn: (text: string) => void;
}) {
  const [value, setValue] = useState(initial);
  // A key press closes the editor, which also blurs it: save only once.
  const done = useRef(false);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      done.current = true;
      onClose();
      return;
    }
    const direction = e.key === 'Enter' ? 'down' : e.key === 'Tab' ? (e.shiftKey ? 'left' : 'right') : null;
    if (!direction) return;
    e.preventDefault();
    done.current = true;
    if (onCommit(value)) onMove(direction);
    else done.current = false;
  };
  const onBlur = () => {
    if (done.current) return;
    done.current = true;
    onCommit(value);
    onClose();
  };

  if (field === 'conditionId') {
    return (
      <span className="px-0.5">
        <select autoFocus className={input} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={onKeyDown} onBlur={onBlur} aria-label="Condition">
          {!CONDITION_OPTIONS.some(([id]) => id === value) && <option value={value}>{value || 'Choose…'}</option>}
          {CONDITION_OPTIONS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </span>
    );
  }
  return (
    <span className="relative px-0.5">
      <input
        autoFocus
        aria-label={COLUMNS.find((c) => c.field === field)?.label}
        className={input}
        value={value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text');
          if (!text.replace(/\r?\n$/, '').includes('\n')) return;
          e.preventDefault();
          done.current = true;
          onPasteColumn(text);
          onClose();
        }}
      />
      {field === 'title' && (
        <span className={`pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 bg-white pl-1 text-[10px] dark:bg-slate-900 ${value.length > TITLE_MAX ? 'text-red-600' : 'text-slate-400'}`}>
          {value.length}/{TITLE_MAX}
        </span>
      )}
    </span>
  );
}
