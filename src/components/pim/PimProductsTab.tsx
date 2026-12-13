import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ImageOff, Search, X } from 'lucide-react';
import {
  pimApi,
  PIM_SORTS,
  PIM_STATUS_LABEL,
  type PimFacets,
  type PimFilters,
  type PimRule,
  type PimSearchResult,
} from '../../lib/pimApi';
import { toProxyUrl } from '../../lib/imageUrl';
import { EmptyState, ErrorState, LoadingPlaceholder } from '../ui/StatusBlock';
import PimProductDrawer from './PimProductDrawer';
import { buttonClass, fmtInt, fmtPrice, inputClass, IssueDetail, ScorePill, StatusBadge } from './pimShared';

const PAGE_SIZE = 50;

/** Filters kept in the URL, with the label shown on the dropdown. */
const SELECT_FILTERS: Array<{ key: keyof PimFilters & string; label: string; facet: string }> = [
  { key: 'ebayStatus', label: 'eBay status', facet: 'ebayStatus' },
  { key: 'issue', label: 'Finding', facet: 'issue' },
  { key: 'source', label: 'Source', facet: 'source' },
  { key: 'brand', label: 'Brand', facet: 'brand' },
  { key: 'make', label: 'Vehicle make', facet: 'make' },
  { key: 'categoryId', label: 'Category', facet: 'categoryId' },
  { key: 'partType', label: 'Part type', facet: 'partType' },
  { key: 'condition', label: 'Condition', facet: 'condition' },
];
const FILTER_KEYS = ['q', ...SELECT_FILTERS.map((f) => f.key), 'inStock', 'hasImages'];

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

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
      .search({ ...filters, sort, page, pageSize: PAGE_SIZE }, controller.signal)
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
  }, [filterKey, sort, page, reload]);

  useEffect(() => {
    const controller = new AbortController();
    pimApi
      .facets(filters, controller.signal)
      .then(setFacets)
      .catch(() => undefined);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, reload]);

  const facetLabel = (facet: string, value: string, label?: string) => {
    if (facet === 'ebayStatus') return PIM_STATUS_LABEL[value as keyof typeof PIM_STATUS_LABEL] ?? value;
    if (facet === 'issue') return rules.get(value)?.label ?? value;
    if (facet === 'categoryId') return label ? `${label} (${value})` : value;
    if (facet === 'condition') return value === '(none)' ? 'Not stated' : value;
    return value;
  };
  const filterValue = (facet: string, value: string) =>
    facet === 'condition' && value === '(none)' ? 'unknown' : value;

  const active = Object.entries(filters).filter(([key]) => key !== 'q');
  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;
  const singleIssue = filters.issue && !filters.issue.includes(',') ? filters.issue : null;
  const tableRef = useRef<HTMLDivElement>(null);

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
          const buckets = facets?.[f.facet] ?? [];
          const current = filters[f.key] ?? '';
          const known = buckets.some((b) => filterValue(f.facet, b.value) === current);
          return (
            <select
              key={f.key}
              aria-label={f.label}
              value={current}
              onChange={(e) => update({ [f.key]: e.target.value || null })}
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
          <p className="text-sm text-slate-500 dark:text-slate-400" aria-live="polite">
            {fmtInt(result.total)} products{result.fuzzy ? ` · nothing matches "${filters.q}" exactly, showing close matches` : ''}{loading ? ' · updating…' : ''}
          </p>
          <div ref={tableRef} className={`overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full min-w-[60rem] text-sm">
              <thead className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Product</th>
                  <th className="px-3 py-2 font-medium">Brand / part no.</th>
                  <th className="px-3 py-2 text-right font-medium">Price</th>
                  <th className="px-3 py-2 text-right font-medium">Qty</th>
                  <th className="px-3 py-2 text-right font-medium">Photos</th>
                  <th className="px-3 py-2 text-right font-medium">Quality</th>
                  <th className="px-3 py-2 font-medium">eBay status</th>
                  <th className="px-3 py-2 font-medium">{singleIssue ? 'What was found' : 'Findings'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {result.items.map((item) => {
                  const blockers = item.issues.filter((code) => rules.get(code)?.ebay === 'blocker');
                  return (
                    <tr
                      key={item.id}
                      onClick={() => update({ product: item.id })}
                      className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    >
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
                            <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
                              {item.sku}
                              {item.category ? ` · ${item.category}` : ''}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="max-w-[12rem] px-3 py-2">
                        <span className="block truncate text-slate-800 dark:text-slate-100">{item.brand ?? <span className="text-red-600 dark:text-red-400">No brand</span>}</span>
                        <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{item.mpn ?? 'No part number'}</span>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtPrice(item.price)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtInt(item.quantity)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{item.imageCount}</td>
                      <td className="px-3 py-2 text-right"><ScorePill score={item.qualityScore} /></td>
                      <td className="px-3 py-2"><StatusBadge status={item.ebayStatus} short /></td>
                      <td className="max-w-[18rem] px-3 py-2 text-xs">
                        {singleIssue ? (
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
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-slate-500 dark:text-slate-400">
              Page {fmtInt(page)} of {fmtInt(pages)}
            </span>
            <div className="flex gap-2">
              <button type="button" className={buttonClass} disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
                Previous
              </button>
              <button type="button" className={buttonClass} disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>
                Next
              </button>
            </div>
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
