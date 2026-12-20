import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight, ExternalLink, Loader2, Package, Pencil, Search, Trash2, X } from 'lucide-react';
import { sanitizeHighlight } from '../../lib/sanitize';
import { getFirstImageUrl } from '../../lib/searchApi';
import type { EnrichmentStatus, SearchItem, SortMode } from '../../types/search';
import { conditionLabel } from '../../types/search';
import TeamBadge from './TeamBadge';
import ListingStatusCell from './ListingStatusCell';
import LiveStoresPopover from './LiveStoresPopover';
import OptimizedImage from '../ui/OptimizedImage';
import SortHeader from '../ui/SortHeader';
import { nextSortMode, sortDirectionFor, type SortColumn } from './catalogSort';

interface Props {
  items: SearchItem[];
  total: number;
  loading: boolean;
  page: number;
  pageSize: number;
  sortMode: SortMode;
  onSortChange: (sort: SortMode) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onQuickView: (id: string, item: SearchItem) => void;
  onPublish?: (id: string) => void;
  onDelete?: (id: string) => void;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onSelectAll?: (ids: string[]) => void;
  /**
   * Intake view (Phase 3 slice 3f): adds storage location, validation,
   * enrichment and fitment columns (from `item.intake`) and hides Condition
   * and Stock. Replaces the Inventory workbench table.
   */
  intake?: boolean;
  /** Saves a row's storage location; omit to show it read-only. */
  onSaveLocation?: (item: SearchItem, location: string) => Promise<void>;
}

const ENRICHMENT_BADGE: Record<EnrichmentStatus, { label: string; className: string }> = {
  idle: { label: 'Needs photos', className: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
  ready: { label: 'Ready to enrich', className: 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300' },
  enriching: { label: 'Enriching…', className: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300' },
  completed: { label: 'Enriched', className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' },
  needs_review: { label: 'Needs review', className: 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300' },
  failed: { label: 'Failed', className: 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300' },
};

/** Storage location cell with an inline editor (Intake view). */
function LocationCell({
  item,
  onSave,
}: {
  item: SearchItem;
  onSave?: (item: SearchItem, location: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(item.location ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editing) {
    return (
      <div className="group flex items-center gap-1">
        <span className="font-mono text-xs text-slate-600 dark:text-slate-300">{item.location || '—'}</span>
        {onSave && (
          <button
            type="button"
            onClick={() => {
              setValue(item.location ?? '');
              setError(null);
              setEditing(true);
            }}
            className="rounded p-0.5 text-slate-400 opacity-0 hover:text-blue-600 group-hover:opacity-100 focus:opacity-100"
            aria-label={`Edit storage location of ${item.customLabelSku ?? 'this part'}`}
          >
            <Pencil size={12} />
          </button>
        )}
      </div>
    );
  }
  const save = async () => {
    if (!onSave) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(item, value.trim());
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="min-w-[9rem]">
      <div className="flex items-center gap-1">
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
            if (e.key === 'Escape') setEditing(false);
          }}
          placeholder="e.g. A-12-3"
          className="w-28 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-xs dark:border-slate-600 dark:bg-slate-800"
          aria-label="Storage location"
        />
        <button type="button" onClick={() => void save()} disabled={saving} className="rounded p-1 text-emerald-600 hover:bg-emerald-50 disabled:opacity-50" aria-label="Save location">
          {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
        </button>
        <button type="button" onClick={() => setEditing(false)} disabled={saving} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Cancel">
          <X size={12} />
        </button>
      </div>
      {error && <p role="alert" className="mt-1 text-[11px] text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

const PAGE_SIZE_OPTIONS = [25, 50, 100, 500];

function formatPrice(raw: string | null) {
  if (!raw) return '—';
  const n = parseFloat(raw.replace(',', '.'));
  return Number.isNaN(n) ? '—' : `$${n.toFixed(2)}`;
}

function formatDate(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatStock(qty: string | null) {
  if (qty == null || qty === '') return '—';
  const n = parseFloat(qty.replace(',', '.'));
  return Number.isNaN(n) ? qty : String(n);
}

export default function CatalogTable({
  items,
  total,
  loading,
  page,
  pageSize,
  sortMode,
  onSortChange,
  onPageChange,
  onPageSizeChange,
  onQuickView,
  onPublish,
  onDelete,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  intake = false,
  onSaveLocation,
}: Props) {
  const [liveFor, setLiveFor] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const allSelected = items.length > 0 && items.every((i) => selectedIds?.has(i.id));
  const someSelected = !allSelected && items.some((i) => selectedIds?.has(i.id));
  const colCount =
    11 + (intake ? 2 : 0) + (onToggleSelect ? 1 : 0) + (onDelete ? 1 : 0); // includes serial #

  const headerFor = (column: SortColumn) => ({
    caps: true,
    direction: sortDirectionFor(sortMode, column),
    onClick: () => onSortChange(nextSortMode(sortMode, column)),
  });

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/40">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[960px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400">
            <tr>
              {onToggleSelect && (
                <th className="w-10 px-3 py-3">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected;
                    }}
                    onChange={() => onSelectAll?.(allSelected ? [] : items.map((i) => i.id))}
                    className="h-4 w-4 cursor-pointer rounded accent-blue-600"
                    aria-label="Select all on page"
                  />
                </th>
              )}
              <th className="w-12 px-3 py-3 text-center">#</th>
              <th className="px-3 py-3"><SortHeader label="SKU / Identifier" {...headerFor('sku')} /></th>
              <th className="w-16 px-3 py-3"><SortHeader label="Image" {...headerFor('image')} /></th>
              <th className="px-3 py-3"><SortHeader label="Title" {...headerFor('title')} /></th>
              {intake && (
                <>
                  <th className="px-3 py-3"><SortHeader label="Storage location" {...headerFor('location')} /></th>
                  <th className="px-3 py-3"><SortHeader label="Validation" {...headerFor('validation')} /></th>
                  <th className="px-3 py-3"><SortHeader label="Enrichment" {...headerFor('enrichment')} /></th>
                  <th className="px-3 py-3"><SortHeader label="Fitments" align="center" {...headerFor('fitments')} /></th>
                </>
              )}
              <th className="px-3 py-3"><SortHeader label="Team" {...headerFor('team')} /></th>
              {!intake && (
                <>
                  <th className="px-3 py-3"><SortHeader label="Condition" {...headerFor('condition')} /></th>
                  <th className="px-3 py-3"><SortHeader label="Stock" align="center" {...headerFor('stock')} /></th>
                </>
              )}
              <th className="px-3 py-3"><SortHeader label="Price" align="right" {...headerFor('price')} /></th>
              <th className="px-3 py-3"><SortHeader label="Date Added" {...headerFor('date')} /></th>
              <th className="px-3 py-3"><SortHeader label="Status" {...headerFor('status')} /></th>
              <th className="w-10 px-3 py-3"><SortHeader label="eBay" align="center" {...headerFor('ebay')} /></th>
              {onDelete && <th className="w-10 px-3 py-3 text-center"> </th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading && items.length === 0 &&
              Array.from({ length: 8 }).map((_, i) => (
                <tr key={i} className="animate-pulse">
                  <td colSpan={colCount} className="px-3 py-4">
                    <div className="h-4 rounded bg-slate-200 dark:bg-slate-800" />
                  </td>
                </tr>
              ))}

            {!loading && items.length === 0 && (
              <tr>
                <td colSpan={colCount} className="px-6 py-16 text-center">
                  <Search className="mx-auto mb-3 text-slate-300 dark:text-slate-600" size={28} />
                  <p className="font-medium text-slate-700 dark:text-slate-200">No results found</p>
                  <p className="mt-1 text-xs text-slate-500">Try adjusting search or filters.</p>
                </td>
              </tr>
            )}

            {items.map((item, index) => {
              const imageUrl = getFirstImageUrl(item.itemPhotoUrl);
              const isSelected = selectedIds?.has(item.id) ?? false;
              const serial = page * pageSize + index + 1;
              return (
                <tr
                  key={item.id}
                  className={`transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40 ${
                    isSelected ? 'bg-blue-50/60 dark:bg-blue-950/20' : ''
                  }`}
                >
                  {onToggleSelect && (
                    <td className="px-3 py-3">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggleSelect(item.id)}
                        className="h-4 w-4 cursor-pointer rounded accent-blue-600"
                      />
                    </td>
                  )}
                  <td className="px-3 py-3 text-center text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {serial}
                  </td>
                  <td className="px-3 py-3 font-mono text-xs text-slate-600 dark:text-slate-300">
                    {item.customLabelSku ?? '—'}
                  </td>
                  <td className="px-3 py-3">
                    {imageUrl ? (
                      <OptimizedImage src={imageUrl} alt="" variant="thumb" aspectRatio="1/1" className="h-11 w-11 rounded-lg" />
                    ) : (
                      <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-100 text-slate-400 dark:bg-slate-800">
                        <Package size={16} />
                      </div>
                    )}
                  </td>
                  <td className="max-w-xs px-3 py-3">
                    <button
                      type="button"
                      onClick={() => onQuickView(item.id, item)}
                      className="line-clamp-2 text-left font-medium text-slate-800 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                    >
                      {item.titleHighlight ? (
                        <span
                          dangerouslySetInnerHTML={{
                            __html: sanitizeHighlight(item.titleHighlight),
                          }}
                        />
                      ) : (
                        item.title ?? 'Untitled'
                      )}
                    </button>
                  </td>
                  {intake && (
                    <>
                      <td className="px-3 py-3">
                        <LocationCell item={item} onSave={onSaveLocation} />
                      </td>
                      <td className="px-3 py-3">
                        {item.intake ? (
                          item.intake.missingFields.length === 0 ? (
                            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">Complete</span>
                          ) : (
                            <span
                              className="text-xs font-medium text-amber-700 dark:text-amber-300"
                              title={`Missing: ${item.intake.missingFields.join(', ')}`}
                            >
                              {item.intake.missingFields.length} missing
                            </span>
                          )
                        ) : (
                          <span className="text-slate-300 dark:text-slate-700">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {item.intake ? (
                          <span
                            className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${ENRICHMENT_BADGE[item.intake.enrichmentStatus].className}`}
                            title={item.intake.failureReason ?? undefined}
                          >
                            {ENRICHMENT_BADGE[item.intake.enrichmentStatus].label}
                          </span>
                        ) : (
                          <span className="text-slate-300 dark:text-slate-700">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-center text-xs tabular-nums text-slate-600 dark:text-slate-300">
                        {item.intake ? item.intake.fitmentCount : '—'}
                      </td>
                    </>
                  )}
                  <td className="px-3 py-3">
                    <TeamBadge name={item.teamName} color={item.teamColor} />
                  </td>
                  {!intake && (
                    <>
                      <td className="px-3 py-3 text-xs text-slate-600 dark:text-slate-300">
                        {conditionLabel(item.conditionId)}
                      </td>
                      <td className="px-3 py-3 text-center text-xs text-slate-600 dark:text-slate-300">
                        {formatStock(item.quantity)}
                      </td>
                    </>
                  )}
                  <td className="px-3 py-3 text-right font-semibold text-slate-800 dark:text-slate-100">
                    {formatPrice(item.startPrice)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-500 dark:text-slate-400">
                    {formatDate(item.importedAt)}
                  </td>
                  <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                    <ListingStatusCell
                      status={item.catalogStatus}
                      onPublish={
                        (item.catalogStatus === 'ready_to_publish' || item.catalogStatus === 'published') && onPublish
                          ? () => onPublish(item.id)
                          : undefined
                      }
                      onShowLive={
                        item.catalogStatus === 'published' && item.customLabelSku
                          ? (e) => {
                              const anchor = e.currentTarget;
                              setLiveFor((cur) => (cur?.id === item.id ? null : { id: item.id, anchor }));
                            }
                          : undefined
                      }
                    />
                    {liveFor?.id === item.id && item.customLabelSku ? (
                      <LiveStoresPopover
                        sku={item.customLabelSku}
                        anchor={liveFor.anchor}
                        onClose={() => setLiveFor(null)}
                        onPublish={onPublish ? () => onPublish(item.id) : undefined}
                      />
                    ) : null}
                  </td>
                  <td className="px-3 py-3 text-center">
                    {item.ebayListingId ? (
                      <a
                        href={`https://www.ebay.com/itm/${item.ebayListingId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`View on eBay (${item.ebayListingId})`}
                        className="inline-flex items-center justify-center rounded-md p-1 text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
                      >
                        <ExternalLink size={15} />
                      </a>
                    ) : (
                      <span className="text-slate-300 dark:text-slate-700">—</span>
                    )}
                  </td>
                  {onDelete && (
                    <td className="px-3 py-3 text-center" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        title="Soft-delete listing"
                        onClick={() => onDelete(item.id)}
                        className="inline-flex items-center justify-center rounded-md p-1 text-red-500 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-3 border-t border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400 sm:flex-row sm:items-center sm:justify-between">
        <p>
          {(selectedIds?.size ?? 0) > 0 && (
            <>
              <span className="font-medium text-blue-700 dark:text-blue-300">
                {(selectedIds?.size ?? 0).toLocaleString()} selected
              </span>
              <span className="mx-2 text-slate-300 dark:text-slate-600">·</span>
            </>
          )}
          Showing{' '}
          <span className="font-medium text-slate-700 dark:text-slate-200">{from}</span> to{' '}
          <span className="font-medium text-slate-700 dark:text-slate-200">{to}</span> of{' '}
          <span className="font-medium text-slate-700 dark:text-slate-200">
            {total.toLocaleString()}
          </span>{' '}
          results
        </p>

        <div className="flex flex-wrap items-center gap-3">
          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={page === 0}
                onClick={() => onPageChange(Math.max(0, page - 1))}
                className="rounded-lg border border-slate-200 p-2 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <ChevronLeft size={14} />
              </button>
              {generatePageNumbers(page, totalPages).map((p, i) =>
                p === -1 ? (
                  <span key={`e-${i}`} className="px-1">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    onClick={() => onPageChange(p)}
                    className={`min-w-8 rounded-lg border px-2 py-1.5 text-xs font-medium ${
                      p === page
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
                    }`}
                  >
                    {p + 1}
                  </button>
                ),
              )}
              <button
                type="button"
                disabled={page >= totalPages - 1}
                onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
                className="rounded-lg border border-slate-200 p-2 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}

          <label className="inline-flex items-center gap-2">
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              {PAGE_SIZE_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n} / page
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {loading && items.length > 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/40 dark:bg-slate-900/40">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
        </div>
      )}
    </div>
  );
}

function generatePageNumbers(current: number, total: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i);
  const pages: number[] = [0];
  const start = Math.max(1, current - 1);
  const end = Math.min(total - 2, current + 1);
  if (start > 1) pages.push(-1);
  for (let i = start; i <= end; i++) pages.push(i);
  if (end < total - 2) pages.push(-1);
  pages.push(total - 1);
  return pages;
}
