import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, ChevronUp, Columns3, Copy, Download, ImageOff, Search, X } from 'lucide-react';
import {
  downloadPimCsv,
  pimApi,
  PIM_SORTS,
  PIM_STATUS_LABEL,
  type PimFacetBucket,
  type PimFacets,
  type PimFilters,
  type PimListItem,
  type PimRule,
  type PimSearchResult,
  type PimStockSource,
} from '../../lib/pimApi';
import { csvText, downloadText } from '../../lib/csv';
import { toProxyUrl } from '../../lib/imageUrl';
import { EmptyState, ErrorState, LoadingPlaceholder } from '../ui/StatusBlock';
import PimProductDrawer from './PimProductDrawer';
import PimSellerHubExport from './PimSellerHubExport';
import PimStockAssign from './PimStockAssign';
import PimStockManager from './PimStockManager';
import {
  buttonClass,
  fmtDateTime,
  fmtInt,
  fmtPrice,
  inputClass,
  IssueDetail,
  ScorePill,
  StatusBadge,
} from './pimShared';

const PAGE_SIZES = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 50;

/** Filters kept in the URL, with the label shown on the dropdown. */
const SELECT_FILTERS: Array<{ key: keyof PimFilters & string; label: string; facet: string }> = [
  { key: 'ebayStatus', label: 'eBay status', facet: 'ebayStatus' },
  { key: 'issue', label: 'Finding', facet: 'issue' },
  { key: 'stockSource', label: 'Source', facet: 'stockSource' },
  { key: 'stockVendor', label: 'Vendor', facet: 'stockVendor' },
  { key: 'brand', label: 'Brand', facet: 'brand' },
  { key: 'make', label: 'Vehicle make', facet: 'make' },
  { key: 'categoryId', label: 'Category', facet: 'categoryId' },
  { key: 'partType', label: 'Part type', facet: 'partType' },
  { key: 'condition', label: 'Condition', facet: 'condition' },
];
/** Source picker options until the list of sources has loaded (the built-in ones; the backend table is the real list). */
const BUILT_IN_SOURCES = ['New vendor', 'Used vendor', 'AKAA Own Stock', 'Blackline Owned Used', '600-car inventory'];

const FILTER_KEYS = [
  'q',
  ...SELECT_FILTERS.map((f) => f.key),
  'inStock',
  'hasImages',
  'notListed',
  'title',
  'sku',
  'mpn',
  'brandText',
  'categoryText',
  'priceMin',
  'priceMax',
  'quantityMin',
  'quantityMax',
  'createdFrom',
  'createdTo',
];

type ViewKey = 'catalogue' | 'listing';
type ColumnKey =
  | 'sku'
  | 'brand'
  | 'category'
  | 'partType'
  | 'condition'
  | 'price'
  | 'qty'
  | 'photos'
  | 'quality'
  | 'listed'
  | 'source'
  | 'stockSource'
  | 'stockVendor'
  | 'status'
  | 'findings'
  | 'created'
  | 'updated';
interface SortPair {
  asc: string;
  desc: string;
  /** Direction the first click on the heading uses. */
  first: 'asc' | 'desc';
}
const COLUMNS: Array<{ key: ColumnKey; label: string; align?: 'right'; sort?: SortPair }> = [
  { key: 'sku', label: 'SKU', sort: { asc: 'sku_asc', desc: 'sku_desc', first: 'asc' } },
  { key: 'brand', label: 'Brand / part no.' },
  { key: 'category', label: 'Category' },
  { key: 'partType', label: 'Part type' },
  { key: 'condition', label: 'Condition' },
  { key: 'price', label: 'Price', align: 'right', sort: { asc: 'price_asc', desc: 'price_desc', first: 'desc' } },
  { key: 'qty', label: 'Qty', align: 'right', sort: { asc: 'quantity_asc', desc: 'quantity_desc', first: 'desc' } },
  { key: 'photos', label: 'Photos', align: 'right' },
  { key: 'quality', label: 'Quality', align: 'right', sort: { asc: 'quality_asc', desc: 'quality_desc', first: 'desc' } },
  { key: 'listed', label: 'Listed on', align: 'right' },
  { key: 'source', label: 'Feed' },
  { key: 'stockSource', label: 'Stock source' },
  { key: 'stockVendor', label: 'Vendor' },
  { key: 'status', label: 'eBay status' },
  { key: 'findings', label: 'Findings' },
  { key: 'created', label: 'Created', sort: { asc: 'created_asc', desc: 'created_desc', first: 'desc' } },
  { key: 'updated', label: 'Updated', sort: { asc: 'updated_asc', desc: 'updated_desc', first: 'desc' } },
];

/** Columns shown by default in each view. */
const VIEW_DEFAULTS: Record<ViewKey, ColumnKey[]> = {
  catalogue: ['brand', 'price', 'qty', 'photos', 'quality', 'status', 'findings'],
  listing: ['sku', 'price', 'qty', 'listed', 'status', 'source', 'stockSource', 'stockVendor', 'created', 'updated'],
};
const COLUMN_STORAGE_KEY = 'pim.products.columns.v1';
type ColumnSettings = Record<ViewKey, ColumnKey[]>;

function loadColumnSettings(): ColumnSettings {
  const known = (list: unknown, fallback: ColumnKey[]): ColumnKey[] =>
    Array.isArray(list)
      ? list.filter((key): key is ColumnKey => COLUMNS.some((c) => c.key === key))
      : fallback;
  try {
    const raw = JSON.parse(localStorage.getItem(COLUMN_STORAGE_KEY) ?? 'null') as Record<string, unknown> | null;
    return {
      catalogue: known(raw?.catalogue, VIEW_DEFAULTS.catalogue),
      listing: known(raw?.listing, VIEW_DEFAULTS.listing),
    };
  } catch {
    return { catalogue: VIEW_DEFAULTS.catalogue, listing: VIEW_DEFAULTS.listing };
  }
}

/** Columns of a CSV made from the selected rows on this page. */
const SELECTION_EXPORT = [
  { key: 'sku', label: 'SKU' },
  { key: 'title', label: 'Title' },
  { key: 'brand', label: 'Brand' },
  { key: 'mpn', label: 'Part number' },
  { key: 'condition', label: 'Condition' },
  { key: 'price', label: 'Price' },
  { key: 'currency', label: 'Currency' },
  { key: 'quantity', label: 'Quantity' },
  { key: 'source', label: 'Feed' },
  { key: 'stockSource', label: 'Stock source' },
  { key: 'stockVendor', label: 'Vendor' },
  { key: 'categoryId', label: 'eBay category id' },
  { key: 'category', label: 'Category' },
  { key: 'partType', label: 'Part type' },
  { key: 'ebayStatus', label: 'eBay status' },
  { key: 'qualityScore', label: 'Quality' },
  { key: 'imageCount', label: 'Photos' },
  { key: 'liveListings', label: 'Live listings' },
  { key: 'importedAt', label: 'Imported' },
  { key: 'sourceUpdatedAt', label: 'Source updated' },
  { key: 'issues', label: 'Findings' },
];

/** Page numbers to show: first, last, the current page and its neighbours, with gaps marked. */
function pageNumbers(page: number, pages: number): Array<number | '…'> {
  const keep = [1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages);
  const sorted = [...new Set(keep)].sort((a, b) => a - b);
  const out: Array<number | '…'> = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

/** The sort to use when a heading is clicked: first click uses the pair's first direction, then toggles. */
function nextSort(current: string, pair: SortPair): string {
  if (current === pair.asc) return pair.desc;
  if (current === pair.desc) return pair.asc;
  return pair.first === 'asc' ? pair.asc : pair.desc;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const todayStamp = () => new Date().toISOString().slice(0, 10);

function Thumb({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <span className="flex h-11 w-11 items-center justify-center rounded-md bg-slate-100 text-slate-400 dark:bg-slate-800">
        <ImageOff size={16} aria-hidden="true" />
      </span>
    );
  }
  return (
    <img
      src={toProxyUrl(url)}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-11 w-11 rounded-md object-cover"
    />
  );
}

/**
 * A filter field that writes to the URL after a short pause, so typing does
 * not run a search for every key press.
 */
function FilterInput({
  label,
  value,
  onCommit,
  type = 'text',
}: {
  label: string;
  value: string;
  onCommit: (value: string | null) => void;
  type?: 'text' | 'number' | 'date';
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const timer = window.setTimeout(() => onCommit(draft.trim() || null), 400);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  return (
    <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
      {label}
      <input
        type={type}
        value={draft}
        min={type === 'number' ? 0 : undefined}
        onChange={(e) => setDraft(e.target.value)}
        className={inputClass}
      />
    </label>
  );
}

export default function PimProductsTab({
  rules,
  canManage,
  onChanged,
}: {
  rules: Map<string, PimRule>;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [typed, setTyped] = useState(params.get('q') ?? '');
  const [result, setResult] = useState<PimSearchResult | null>(null);
  const [facets, setFacets] = useState<PimFacets | null>(null);
  const [stockSources, setStockSources] = useState<PimStockSource[] | null>(null);
  const [sourcesReload, setSourcesReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [columnSettings, setColumnSettings] = useState<ColumnSettings>(loadColumnSettings);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const columnsRef = useRef<HTMLDivElement>(null);

  const filters = useMemo(() => {
    const out: Record<string, string> = {};
    for (const key of FILTER_KEYS) {
      const value = params.get(key);
      if (value) out[key] = value;
    }
    return out;
  }, [params]);
  const filterKey = JSON.stringify(filters);
  const sort = params.get('sort') ?? (filters.q ? 'relevance' : 'issues_desc');
  const page = Math.max(1, Number(params.get('page')) || 1);
  const pageSize = PAGE_SIZES.includes(Number(params.get('pageSize'))) ? Number(params.get('pageSize')) : DEFAULT_PAGE_SIZE;
  const view: ViewKey = params.get('view') === 'listing' ? 'listing' : 'catalogue';
  const openId = params.get('product');

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') next.delete(key);
      else next.set(key, value);
    }
    if (!('page' in changes) && !('product' in changes)) next.delete('page');
    setParams(next);
  };

  // Typing searches after a short pause.
  const urlQuery = params.get('q') ?? '';
  useEffect(() => setTyped(urlQuery), [urlQuery]);
  useEffect(() => {
    if (typed.trim() === urlQuery) return;
    const timer = window.setTimeout(() => update({ q: typed.trim() || null }), 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    pimApi
      .search({ ...filters, sort, page, pageSize }, controller.signal)
      .then((data) => {
        setResult(data);
        setError(null);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : 'Search failed');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, sort, page, pageSize, reload]);

  useEffect(() => {
    const controller = new AbortController();
    pimApi
      .facets(filters, controller.signal)
      .then(setFacets)
      .catch(() => undefined);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, reload]);

  // The sources and vendors the pickers and the manage dialog work from.
  useEffect(() => {
    pimApi
      .stockSources()
      .then(setStockSources)
      .catch(() => undefined);
  }, [sourcesReload]);

  // A selection belongs to the rows on screen: it is cleared when they change.
  useEffect(() => setSelected(new Set()), [filterKey, sort, page, pageSize]);
  // "Copied" feedback fades after a moment.
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  // The Columns menu closes on a click outside it, or on Escape.
  useEffect(() => {
    if (!columnsOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (!columnsRef.current?.contains(event.target as Node)) setColumnsOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setColumnsOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [columnsOpen]);
  // Messages about a failed action fade after a few seconds.
  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => setSuccess(null), 6000);
    return () => window.clearTimeout(timer);
  }, [success]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /** After a source or vendor was set: reload the list, the counts and the picker. */
  const assigned = (message: string) => {
    setNotice(null);
    setSuccess(message);
    setSelected(new Set());
    setSourcesReload((n) => n + 1);
    setReload((n) => n + 1);
  };

  const facetLabel = (facet: string, value: string, label?: string) => {
    if (facet === 'ebayStatus') return PIM_STATUS_LABEL[value as keyof typeof PIM_STATUS_LABEL] ?? value;
    if (facet === 'issue') return rules.get(value)?.label ?? value;
    if (facet === 'categoryId') return label ? `${label} (${value})` : value;
    if (facet === 'condition') return value === '(none)' ? 'Not stated' : value;
    if (facet === 'stockSource') return value === '(none)' ? 'Not assigned' : value;
    if (facet === 'stockVendor') return value === '(none)' ? 'No vendor' : value;
    return value;
  };
  const filterValue = (facet: string, value: string) =>
    facet === 'condition' && value === '(none)' ? 'unknown' : value;
  const chosenSource = stockSources?.find((s) => s.name === filters.stockSource) ?? null;
  /**
   * Picker options: every stock source (0 where empty) and, once a source is
   * picked, its vendors; otherwise the facet's own buckets.
   */
  const bucketsFor = (facet: string): PimFacetBucket[] => {
    const found = facets?.[facet] ?? [];
    if (facet === 'stockSource') {
      const names = stockSources ? stockSources.map((s) => s.name) : BUILT_IN_SOURCES;
      return [...names, '(none)'].map((value) => found.find((b) => b.value === value) ?? { value, count: 0 });
    }
    if (facet === 'stockVendor') {
      if (!chosenSource) return [];
      return [
        ...chosenSource.vendors.map((v) => ({ value: v.name, count: v.products })),
        { value: '(none)', count: chosenSource.noVendor },
      ];
    }
    return found;
  };

  const active = Object.entries(filters).filter(([key]) => key !== 'q');
  const pages = result ? Math.max(1, Math.ceil(result.total / pageSize)) : 1;
  const singleIssue = filters.issue && !filters.issue.includes(',') ? filters.issue : null;
  const tableRef = useRef<HTMLDivElement>(null);

  const visible = new Set(columnSettings[view]);
  const shownColumns = COLUMNS.filter((c) => visible.has(c.key) || (singleIssue !== null && c.key === 'findings'));
  const setViewColumns = (keys: ColumnKey[]) => {
    const next = { ...columnSettings, [view]: keys };
    setColumnSettings(next);
    localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(next));
  };
  const toggleColumn = (key: ColumnKey) => {
    const keys = visible.has(key) ? columnSettings[view].filter((k) => k !== key) : [...columnSettings[view], key];
    setViewColumns(COLUMNS.filter((c) => keys.includes(c.key)).map((c) => c.key));
  };

  const pageItems = result?.items ?? [];
  const allOnPage = pageItems.length > 0 && pageItems.every((item) => selected.has(item.id));
  const toggleAll = () => {
    setSelected((current) => {
      const next = new Set(current);
      for (const item of pageItems) {
        if (allOnPage) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };
  const toggleOne = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const selectedItems = pageItems.filter((item) => selected.has(item.id));

  const exportAll = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await downloadPimCsv(pimApi.exportUrl(filters));
    } catch (e) {
      setExportError(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };
  const exportSelected = () => {
    downloadText(csvText(selectedItems, SELECTION_EXPORT), `pim-selected-${todayStamp()}.csv`);
  };
  const copySkus = async (skus: string[], marker: string) => {
    if (await copyText(skus.join('\n'))) setCopied(marker);
    else setNotice('Copy failed: the browser did not allow clipboard access. Select the SKUs and copy them by hand.');
  };

  const headingLabel = (column: (typeof COLUMNS)[number]) =>
    column.key === 'findings' && singleIssue ? 'What was found' : column.label;

  const cell = (key: ColumnKey, item: PimListItem, blockers: string[]) => {
    switch (key) {
      case 'sku':
        return <span className="font-mono text-xs text-slate-800 dark:text-slate-100">{item.sku}</span>;
      case 'brand':
        return (
          <div className="max-w-[12rem]">
            <span className="block truncate text-slate-800 dark:text-slate-100">{item.brand ?? <span className="text-red-600 dark:text-red-400">No brand</span>}</span>
            <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{item.mpn ?? 'No part number'}</span>
          </div>
        );
      case 'category':
        return <span className="block max-w-[14rem] truncate" title={item.categoryId ?? undefined}>{item.category ?? '-'}</span>;
      case 'partType':
        return <span className="block max-w-[12rem] truncate">{item.partType ?? '-'}</span>;
      case 'condition':
        return item.condition ?? <span className="text-slate-400">Not stated</span>;
      case 'price':
        return <span className="tabular-nums">{fmtPrice(item.price)}</span>;
      case 'qty':
        return <span className="tabular-nums">{fmtInt(item.quantity)}</span>;
      case 'photos':
        return <span className="tabular-nums">{item.imageCount}</span>;
      case 'quality':
        return <ScorePill score={item.qualityScore} />;
      case 'listed':
        return item.liveListings === 0 ? (
          <span className="font-medium text-red-700 dark:text-red-400">Not listed</span>
        ) : (
          <span className="tabular-nums">{fmtInt(item.liveListings)} live</span>
        );
      case 'source':
        return item.source ?? '-';
      case 'stockSource':
        return item.stockSource ?? 'Not assigned';
      case 'stockVendor':
        return item.stockVendor ?? <span className="text-slate-400">-</span>;
      case 'status':
        return <StatusBadge status={item.ebayStatus} short />;
      case 'findings':
        return singleIssue ? (
          <IssueDetail detail={item.issueDetail} />
        ) : item.issues.length === 0 ? (
          <span className="text-slate-400">None</span>
        ) : (
          <span className="text-slate-600 dark:text-slate-300">
            {blockers.length > 0 ? (
              <span className="font-medium text-red-700 dark:text-red-400">
                {rules.get(blockers[0])?.label}
                {blockers.length > 1 ? ` +${blockers.length - 1}` : ''}
                {item.issues.length > blockers.length ? ' · ' : ''}
              </span>
            ) : null}
            {item.issues.length > blockers.length ? `${item.issues.length - blockers.length} other` : ''}
          </span>
        );
      case 'created':
        return <span className="whitespace-nowrap text-xs">{fmtDateTime(item.importedAt ?? null)}</span>;
      case 'updated':
        return <span className="whitespace-nowrap text-xs">{fmtDateTime(item.sourceUpdatedAt ?? null)}</span>;
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <label className="relative flex-1">
          <span className="sr-only">Search products</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Search by words, SKU or part number in any notation"
            className={`${inputClass} w-full pl-9`}
          />
        </label>
        <div role="group" aria-label="View" className="inline-flex w-fit rounded-lg border border-slate-200 p-0.5 dark:border-slate-700">
          {(['catalogue', 'listing'] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => update({ view: key === 'catalogue' ? null : key })}
              className={`rounded-md px-3 py-1.5 text-sm ${
                view === key
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {key === 'catalogue' ? 'Catalogue' : 'Listing'}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          Sort
          <select value={sort} onChange={(e) => update({ sort: e.target.value })} className={inputClass}>
            {PIM_SORTS.filter((s) => s.value !== 'relevance' || filters.q).map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {SELECT_FILTERS.map((f) => {
          // The vendor picker belongs to the chosen source.
          if (f.key === 'stockVendor' && !chosenSource) return null;
          const buckets = bucketsFor(f.facet);
          const current = filters[f.key] ?? '';
          const known = buckets.some((b) => filterValue(f.facet, b.value) === current);
          return (
            <select
              key={f.key}
              aria-label={f.label}
              value={current}
              onChange={(e) =>
                update(f.key === 'stockSource' ? { stockSource: e.target.value || null, stockVendor: null } : { [f.key]: e.target.value || null })
              }
              className={`${inputClass} max-w-[13rem] ${current ? 'border-slate-900 font-medium dark:border-slate-100' : ''}`}
            >
              <option value="">{f.label}: all</option>
              {current && !known ? <option value={current}>{facetLabel(f.facet, current)}</option> : null}
              {buckets.map((b) => (
                <option key={b.value} value={filterValue(f.facet, b.value)}>
                  {facetLabel(f.facet, b.value, b.label)} ({fmtInt(b.count)})
                </option>
              ))}
            </select>
          );
        })}
        <label className="inline-flex items-center gap-1.5 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={filters.inStock === 'true'} onChange={(e) => update({ inStock: e.target.checked ? 'true' : null })} />
          In stock
        </label>
        <label className="inline-flex items-center gap-1.5 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={filters.hasImages === 'false'} onChange={(e) => update({ hasImages: e.target.checked ? 'false' : null })} />
          No photos
        </label>
        {canManage ? (
          <PimStockManager
            sources={stockSources ?? []}
            buttonClass={buttonClass}
            onChanged={() => {
              setSourcesReload((n) => n + 1);
              setReload((n) => n + 1);
            }}
          />
        ) : null}
        {active.length > 0 || filters.q ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-sm text-slate-600 underline-offset-2 hover:underline dark:text-slate-300"
            onClick={() => {
              setTyped('');
              setParams({ tab: 'products' });
            }}
          >
            <X size={14} aria-hidden="true" />
            Clear all
          </button>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <FilterInput label="Title contains (every word)" value={filters.title ?? ''} onCommit={(v) => update({ title: v })} />
        <FilterInput label="SKU (exact, case-sensitive)" value={filters.sku ?? ''} onCommit={(v) => update({ sku: v })} />
        <FilterInput label="Part number (exact, case-sensitive)" value={filters.mpn ?? ''} onCommit={(v) => update({ mpn: v })} />
        <FilterInput label="Brand contains" value={filters.brandText ?? ''} onCommit={(v) => update({ brandText: v })} />
        <FilterInput label="Category contains" value={filters.categoryText ?? ''} onCommit={(v) => update({ categoryText: v })} />
        <div className="grid grid-cols-2 gap-2">
          <FilterInput type="number" label="Price from" value={filters.priceMin ?? ''} onCommit={(v) => update({ priceMin: v })} />
          <FilterInput type="number" label="Price to" value={filters.priceMax ?? ''} onCommit={(v) => update({ priceMax: v })} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <FilterInput type="number" label="Quantity from" value={filters.quantityMin ?? ''} onCommit={(v) => update({ quantityMin: v })} />
          <FilterInput type="number" label="Quantity to" value={filters.quantityMax ?? ''} onCommit={(v) => update({ quantityMax: v })} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <FilterInput type="date" label="Created from" value={filters.createdFrom ?? ''} onCommit={(v) => update({ createdFrom: v })} />
          <FilterInput type="date" label="Created to" value={filters.createdTo ?? ''} onCommit={(v) => update({ createdTo: v })} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <label className="inline-flex items-center gap-1.5 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={filters.notListed === 'true'} onChange={(e) => update({ notListed: e.target.checked ? 'true' : null })} />
          Not listed on any eBay account
        </label>
      </div>

      {singleIssue && rules.get(singleIssue) ? (
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
          <span className="font-semibold">{rules.get(singleIssue)!.label}.</span> {rules.get(singleIssue)!.fix}
        </p>
      ) : null}

      {error ? <ErrorState message={error} onRetry={() => setReload((n) => n + 1)} /> : null}
      {!result && loading ? <LoadingPlaceholder rows={6} /> : null}
      {result && result.total === 0 && !loading ? (
        <EmptyState title="No products match" description="Try fewer filters or a shorter search." />
      ) : null}

      {result && result.total > 0 ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-500 dark:text-slate-400" aria-live="polite">
              {fmtInt(result.total)} products{result.fuzzy ? ` · nothing matches "${filters.q}" exactly, showing close matches` : ''}{loading ? ' · updating…' : ''}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div ref={columnsRef} className="relative">
                <button type="button" className={buttonClass} aria-expanded={columnsOpen} onClick={() => setColumnsOpen((open) => !open)}>
                  <Columns3 size={14} aria-hidden="true" />
                  Columns
                </button>
                {columnsOpen ? (
                  <div className="absolute right-0 z-20 mt-2 w-64 space-y-2 rounded-xl border border-slate-200 bg-white p-3 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                    {COLUMNS.map((c) => (
                      <label key={c.key} className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                        <input type="checkbox" checked={visible.has(c.key)} onChange={() => toggleColumn(c.key)} />
                        {c.label}
                      </label>
                    ))}
                    <button
                      type="button"
                      className="text-sm text-slate-600 underline-offset-2 hover:underline dark:text-slate-300"
                      onClick={() => setViewColumns(VIEW_DEFAULTS[view])}
                    >
                      Reset to {view === 'listing' ? 'listing' : 'catalogue'} default
                    </button>
                  </div>
                ) : null}
              </div>
              <button type="button" className={buttonClass} disabled={exporting} onClick={exportAll}>
                <Download size={14} aria-hidden="true" />
                {exporting ? 'Exporting…' : 'Export CSV'}
              </button>
              {canManage && selected.size === 0 ? (
                <PimStockAssign
                  sources={stockSources ?? []}
                  filters={filters}
                  selectedIds={[]}
                  total={result?.total ?? null}
                  buttonClass={buttonClass}
                  onDone={assigned}
                  align="right"
                />
              ) : null}
              <PimSellerHubExport
                filters={filters}
                selectedIds={[...selected]}
                total={result?.total ?? null}
                buttonClass={buttonClass}
              />
            </div>
          </div>
          {exportError ? <p className="text-sm text-red-600 dark:text-red-400">{exportError}</p> : null}
          {notice ? <p role="status" className="text-sm text-red-600 dark:text-red-400">{notice}</p> : null}
          {success ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{success}</p> : null}

          {selected.size > 0 ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-800 dark:bg-slate-900">
              <span className="font-medium text-slate-800 dark:text-slate-100">{fmtInt(selected.size)} selected</span>
              <button
                type="button"
                className={buttonClass}
                onClick={() => copySkus(selectedItems.map((i) => i.sku), 'selection')}
              >
                {copied === 'selection' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                {copied === 'selection' ? 'Copied' : 'Copy SKUs'}
              </button>
              <button type="button" className={buttonClass} onClick={exportSelected}>
                <Download size={14} aria-hidden="true" />
                Export selected
              </button>
              {canManage ? (
                <PimStockAssign
                  sources={stockSources ?? []}
                  filters={filters}
                  selectedIds={[...selected]}
                  total={result?.total ?? null}
                  buttonClass={buttonClass}
                  onDone={assigned}
                  align="right"
                />
              ) : null}
              <button type="button" className="text-slate-600 underline-offset-2 hover:underline dark:text-slate-300" onClick={() => setSelected(new Set())}>
                Clear
              </button>
              <span className="text-xs text-slate-500 dark:text-slate-400">Selections are kept to this page.</span>
            </div>
          ) : null}

          <div ref={tableRef} className={`overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full min-w-[60rem] text-sm">
              <thead className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="w-10 px-3 py-2">
                    <input type="checkbox" aria-label="Select this page" checked={allOnPage} onChange={toggleAll} />
                  </th>
                  <th className="px-3 py-2 font-medium">
                    <SortHeading label="Product" pair={{ asc: 'title_asc', desc: 'title_desc', first: 'asc' }} current={sort} onSort={(next) => update({ sort: next })} />
                  </th>
                  {shownColumns.map((c) => (
                    <th key={c.key} className={`px-3 py-2 font-medium ${c.align === 'right' ? 'text-right' : ''}`}>
                      {c.sort ? (
                        <SortHeading label={headingLabel(c)} pair={c.sort} current={sort} onSort={(next) => update({ sort: next })} />
                      ) : (
                        headingLabel(c)
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {pageItems.map((item) => {
                  const blockers = item.issues.filter((code) => rules.get(code)?.ebay === 'blocker');
                  return (
                    <tr
                      key={item.id}
                      onClick={() => update({ product: item.id })}
                      className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 ${selected.has(item.id) ? 'bg-slate-50 dark:bg-slate-800/40' : ''}`}
                    >
                      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${item.sku}`}
                          checked={selected.has(item.id)}
                          onChange={() => toggleOne(item.id)}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-3">
                          <Thumb url={item.image} />
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                update({ product: item.id });
                              }}
                              className="block max-w-[26rem] truncate text-left font-medium text-slate-900 underline-offset-2 hover:underline dark:text-slate-100"
                            >
                              {item.title}
                            </button>
                            <span className="flex items-center gap-1 truncate text-xs text-slate-500 dark:text-slate-400">
                              <span className="truncate">
                                {item.sku}
                                {item.category ? ` · ${item.category}` : ''}
                              </span>
                              <button
                                type="button"
                                aria-label={`Copy SKU ${item.sku}`}
                                title="Copy SKU"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void copySkus([item.sku], item.sku);
                                }}
                                className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              >
                                {copied === item.sku ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                              </button>
                            </span>
                          </div>
                        </div>
                      </td>
                      {shownColumns.map((c) => (
                        <td key={c.key} className={`px-3 py-2 ${c.align === 'right' ? 'text-right' : ''}`}>
                          {cell(c.key, item, blockers)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
              <label className="flex items-center gap-2">
                Rows per page
                <select
                  aria-label="Rows per page"
                  value={pageSize}
                  onChange={(e) => update({ pageSize: Number(e.target.value) === DEFAULT_PAGE_SIZE ? null : e.target.value })}
                  className={inputClass}
                >
                  {PAGE_SIZES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <span>
                Page {fmtInt(page)} of {fmtInt(pages)}
              </span>
            </div>
            <nav aria-label="Pages" className="flex flex-wrap items-center gap-1">
              <button type="button" className={buttonClass} disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
                Previous
              </button>
              {pageNumbers(page, pages).map((n, i) =>
                n === '…' ? (
                  <span key={`gap-${i}`} className="px-2 text-slate-400">
                    …
                  </span>
                ) : (
                  <button
                    key={n}
                    type="button"
                    aria-current={n === page ? 'page' : undefined}
                    onClick={() => update({ page: String(n) })}
                    className={`min-w-[2.25rem] rounded-md px-2 py-1.5 text-sm tabular-nums ${
                      n === page
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    {fmtInt(n)}
                  </button>
                ),
              )}
              <button type="button" className={buttonClass} disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>
                Next
              </button>
            </nav>
          </div>
        </>
      ) : null}

      {openId ? (
        <PimProductDrawer
          id={openId}
          canManage={canManage}
          onClose={() => update({ product: null })}
          onOpen={(id) => update({ product: id })}
          onChanged={() => {
            setReload((n) => n + 1);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

/** A column heading that sorts the list when clicked, with the current direction shown. */
function SortHeading({
  label,
  pair,
  current,
  onSort,
}: {
  label: string;
  pair: SortPair;
  current: string;
  onSort: (next: string) => void;
}) {
  const direction = current === pair.asc ? 'asc' : current === pair.desc ? 'desc' : null;
  return (
    <button
      type="button"
      onClick={() => onSort(nextSort(current, pair))}
      className="inline-flex items-center gap-1 whitespace-nowrap hover:text-slate-800 dark:hover:text-slate-100"
    >
      {label}
      {direction === 'asc' ? <ChevronUp size={12} aria-hidden="true" /> : null}
      {direction === 'desc' ? <ChevronDown size={12} aria-hidden="true" /> : null}
    </button>
  );
}
