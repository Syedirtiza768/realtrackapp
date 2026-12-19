import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Loader2, RefreshCw } from 'lucide-react';
import { pimApi, PIM_STATUS_LABEL, type PimEbayStatus, type PimOverview, type PimRule } from '../../lib/pimApi';
import { usePermissions } from '../../hooks/usePermissions';
import WorkspacePageHeader from '../layout/WorkspacePageHeader';
import { EmptyState, ErrorState, LoadingPlaceholder } from '../ui/StatusBlock';
import PimEnrichmentTab from './PimEnrichmentTab';
import PimProductsTab from './PimProductsTab';
import { buttonClass, Card, fmtDateTime, fmtInt, fmtMoney, fmtPct, fmtPrice, ImpactBadge } from './pimShared';

/**
 * Product Information Management (/auto-parts/pim).
 *
 * Overview and Findings read one precomputed digest (GET /api/pim/overview);
 * Products searches the product master; Enrichment reviews proposed values.
 * The tab and every filter live in the URL, so a view can be shared as a link.
 */

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'products', label: 'Products' },
  { key: 'findings', label: 'Findings' },
  { key: 'enrichment', label: 'Enrichment' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

export type OpenProducts = (filters: Record<string, string>) => void;

export default function PimPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.key === params.get('tab'))?.key ?? 'overview') as TabKey;
  const { has } = usePermissions();
  const canManage = has('pim.manage');

  const [overview, setOverview] = useState<PimOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      setOverview(await pimApi.overview());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the overview');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // While an analysis runs, check back until it finishes.
  const running = overview?.analysis.running ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(timer);
  }, [running, load]);

  const setTab = (next: TabKey) => setParams(next === 'overview' ? {} : { tab: next });
  const openProducts: OpenProducts = useCallback(
    (filters) => setParams({ tab: 'products', ...filters }),
    [setParams],
  );

  const runAnalysis = async () => {
    setStarting(true);
    try {
      await pimApi.runAnalysis();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the analysis');
    } finally {
      setStarting(false);
    }
  };

  const rules = useMemo(
    () => new Map((overview?.rules ?? []).map((rule) => [rule.code, rule])),
    [overview],
  );

  return (
    <div className="space-y-5 p-4 lg:p-6">
      <WorkspacePageHeader
        eyebrow="Auto Parts"
        title="Product information"
        subtitle={
          overview ? (
            <>
              {fmtInt(overview.products)} products
              {overview.lastImport ? <> from {overview.lastImport.fileName}</> : null}
              {overview.catalogSync ? (
                <>
                  {' '}· catalogue synced {fmtDateTime(overview.catalogSync.finishedAt)}
                  {overview.catalogSync.added > 0 ? <> (+{fmtInt(overview.catalogSync.added)} new)</> : null}
                </>
              ) : null}
              {overview.analysis.finishedAt ? <> · analysed {fmtDateTime(overview.analysis.finishedAt)}</> : null}
            </>
          ) : (
            'The product master, checked for gaps, anomalies and eBay readiness.'
          )
        }
      >
        {running ? (
          <span className="inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300" role="status">
            <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            Analysis running…
          </span>
        ) : canManage && overview && overview.products > 0 ? (
          <button type="button" className={buttonClass} onClick={runAnalysis} disabled={starting}>
            <RefreshCw size={14} aria-hidden="true" />
            Re-run analysis
          </button>
        ) : null}
      </WorkspacePageHeader>

      <div className="flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800" role="tablist" aria-label="Product information views">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${
              tab === t.key
                ? 'border-slate-900 text-slate-900 dark:border-slate-100 dark:text-slate-100'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            {t.label}
            {t.key === 'enrichment' && overview?.summary ? (
              <span className="ml-1.5 text-xs text-slate-400">
                {fmtInt(overview.summary.suggestions.reduce((sum, s) => sum + s.pending, 0))}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {!overview && !error ? <LoadingPlaceholder rows={4} /> : null}

      {overview && overview.products === 0 ? (
        <EmptyState
          title="No products loaded yet"
          description={
            <>
              Load a PIM export on the server with{' '}
              <code className="rounded bg-slate-100 px-1 py-0.5 text-xs dark:bg-slate-800">npm run pim:import -- &lt;file&gt;</code>
              . The file is read as a stream, so its size does not matter.
            </>
          }
        />
      ) : null}

      {overview && overview.products > 0 ? (
        <>
          {tab === 'overview' ? <OverviewTab overview={overview} rules={rules} openProducts={openProducts} /> : null}
          {tab === 'products' ? <PimProductsTab rules={rules} canManage={canManage} onChanged={load} /> : null}
          {tab === 'findings' ? <FindingsTab overview={overview} openProducts={openProducts} /> : null}
          {tab === 'enrichment' ? <PimEnrichmentTab canManage={canManage} onChanged={load} analysisRunning={running} /> : null}
        </>
      ) : null}
    </div>
  );
}

// ── Overview ────────────────────────────────────────────────────────────

const STATUS_BAR: Record<PimEbayStatus, string> = {
  ready: 'bg-emerald-500',
  optimize: 'bg-amber-400',
  blocked: 'bg-red-500',
};
const STATUS_HELP: Record<PimEbayStatus, string> = {
  ready: 'Nothing would stop these on eBay and no optimization is outstanding.',
  optimize: 'Can be listed, but lose search visibility or break a best practice.',
  blocked: 'eBay would reject these, or there is nothing to sell.',
};

function OverviewTab({
  overview,
  rules,
  openProducts,
}: {
  overview: PimOverview;
  rules: Map<string, PimRule>;
  openProducts: OpenProducts;
}) {
  const s = overview.summary;
  if (!s) {
    return (
      <EmptyState
        title="Not analysed yet"
        description="Products are loaded but no analysis has finished. Use Re-run analysis."
      />
    );
  }
  const statuses: PimEbayStatus[] = ['ready', 'optimize', 'blocked'];
  const blockers = s.issues
    .filter((i) => rules.get(i.code)?.ebay === 'blocker')
    .slice(0, 8);
  const optimizations = s.issues
    .filter((i) => rules.get(i.code)?.ebay === 'optimize' && rules.get(i.code)?.severity !== 'info')
    .slice(0, 8);
  const pending = s.suggestions.reduce((sum, x) => sum + x.pending, 0);

  return (
    <div className="space-y-5">
      <Card title="eBay readiness">
        <div className="space-y-4 p-4">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden="true">
            {statuses.map((status) => (
              <div key={status} className={STATUS_BAR[status]} style={{ width: `${(s.ebay[status] / Math.max(1, s.products)) * 100}%` }} />
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {statuses.map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => openProducts({ ebayStatus: status })}
                className="rounded-lg border border-slate-200 p-3 text-left hover:border-slate-400 dark:border-slate-800 dark:hover:border-slate-600"
              >
                <span className="flex items-center gap-2 text-sm font-medium text-slate-600 dark:text-slate-300">
                  <span className={`h-2.5 w-2.5 rounded-full ${STATUS_BAR[status]}`} aria-hidden="true" />
                  {PIM_STATUS_LABEL[status]}
                </span>
                <span className="mt-1 block text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtInt(s.ebay[status])}
                  <span className="ml-2 text-sm font-medium text-slate-500">{fmtPct(s.ebay[status], s.products)}</span>
                </span>
                <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{STATUS_HELP[status]}</span>
              </button>
            ))}
          </div>
        </div>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Average quality score" value={`${s.quality.average} / 100`} note={`${fmtInt(s.quality.bands.A)} at 90+, ${fmtInt(s.quality.bands.D)} under 50`} />
        <Stat label="Units in stock" value={fmtInt(s.stock.units)} note={`${fmtInt(s.stock.outOfStock)} products at zero`} />
        <Stat label="Stock value at list price" value={fmtMoney(s.stock.value)} note={s.price ? `median price ${fmtPrice(s.price.median)}` : undefined} />
        <Stat label="Enrichment suggestions" value={fmtInt(pending)} note="values that can be filled from data already here" />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <IssueList title="What blocks listings" empty="Nothing blocks a listing." issues={blockers} rules={rules} total={s.products} openProducts={openProducts} />
        <IssueList title="Biggest optimization gaps" empty="No optimization gaps found." issues={optimizations} rules={rules} total={s.products} openProducts={openProducts} />
      </div>

      <Card title="Field coverage">
        <div className="grid gap-x-8 gap-y-2 p-4 sm:grid-cols-2">
          {s.coverage.map((c) => (
            <div key={c.field} className="flex items-center gap-3 text-sm">
              <span className="w-48 shrink-0 truncate text-slate-700 dark:text-slate-200">{c.label}</span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden="true">
                <span className="block h-full rounded-full bg-slate-500 dark:bg-slate-400" style={{ width: `${c.pct}%` }} />
              </span>
              <span className="w-14 shrink-0 text-right tabular-nums text-slate-900 dark:text-slate-100">{c.pct}%</span>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <GroupTable
          title="By source"
          rows={s.sources.map((r) => ({ key: r.source, label: r.source, ...r }))}
          onOpen={(key) => openProducts({ source: key })}
          extra={{ header: 'Stock value', cell: (r) => fmtMoney((r as { value?: number }).value) }}
        />
        <GroupTable
          title="Largest brands"
          rows={s.brands.map((r) => ({ key: r.brand, label: r.brand, ...r }))}
          onOpen={(key) => openProducts({ brand: key === '(no brand)' ? '(none)' : key })}
        />
      </div>
      <GroupTable
        title="Largest categories"
        rows={s.categories.map((r) => ({ key: r.categoryId, label: r.category, ...r }))}
        onOpen={(key) => openProducts({ categoryId: key || '(none)' })}
      />

      <Card title="Not in the source data">
        <div className="p-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            The export has 17 fields. These are needed to publish on eBay and are absent for every product, so no
            per-product finding lists them:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-200">
            {overview.notInSource.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      </Card>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{value}</p>
      {note ? <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{note}</p> : null}
    </div>
  );
}

function IssueList({
  title,
  empty,
  issues,
  rules,
  total,
  openProducts,
}: {
  title: string;
  empty: string;
  issues: Array<{ code: string; products: number }>;
  rules: Map<string, PimRule>;
  total: number;
  openProducts: OpenProducts;
}) {
  const max = Math.max(1, ...issues.map((i) => i.products));
  return (
    <Card title={title}>
      {issues.length === 0 ? (
        <p className="p-4 text-sm text-slate-500">{empty}</p>
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {issues.map((issue) => (
            <li key={issue.code}>
              <button
                type="button"
                onClick={() => openProducts({ issue: issue.code })}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800/60"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-slate-800 dark:text-slate-100">
                    {rules.get(issue.code)?.label ?? issue.code}
                  </span>
                  <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden="true">
                    <span className="block h-full rounded-full bg-slate-400" style={{ width: `${(issue.products / max) * 100}%` }} />
                  </span>
                </span>
                <span className="w-24 shrink-0 text-right tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtInt(issue.products)}
                  <span className="ml-1.5 text-xs text-slate-500">{fmtPct(issue.products, total)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

type GroupRow = { key: string; label: string; products: number; avgQuality: number; ready: number; blocked: number };

function GroupTable({
  title,
  rows,
  onOpen,
  extra,
}: {
  title: string;
  rows: GroupRow[];
  onOpen: (key: string) => void;
  extra?: { header: string; cell: (row: GroupRow) => string };
}) {
  return (
    <Card title={title}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500 dark:text-slate-400">
            <tr>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-3 py-2 text-right font-medium">Products</th>
              <th className="px-3 py-2 text-right font-medium">Quality</th>
              <th className="px-3 py-2 text-right font-medium">Ready</th>
              <th className="px-3 py-2 text-right font-medium">Blocked</th>
              {extra ? <th className="px-4 py-2 text-right font-medium">{extra.header}</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((row) => (
              <tr key={row.key} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                <td className="max-w-[16rem] truncate px-4 py-2">
                  <button type="button" onClick={() => onOpen(row.key)} className="font-medium text-slate-800 underline-offset-2 hover:underline dark:text-slate-100">
                    {row.label}
                  </button>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{fmtInt(row.products)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{row.avgQuality}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmtPct(row.ready, row.products)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmtPct(row.blocked, row.products)}</td>
                {extra ? <td className="px-4 py-2 text-right tabular-nums">{extra.cell(row)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ── Findings ────────────────────────────────────────────────────────────

const FINDING_GROUPS: Array<{ title: string; note: string; match: (rule: PimRule) => boolean }> = [
  { title: 'Blocks listing', note: 'eBay would reject the listing, or the item cannot be sold as it stands.', match: (r) => r.ebay === 'blocker' },
  { title: 'Optimization', note: 'Listable, but costs search visibility or breaks an eBay best practice.', match: (r) => r.ebay === 'optimize' },
  { title: 'Data checks', note: 'Worth a look; no direct effect on eBay.', match: (r) => r.ebay === null },
];

function FindingsTab({ overview, openProducts }: { overview: PimOverview; openProducts: OpenProducts }) {
  const counts = new Map((overview.summary?.issues ?? []).map((i) => [i.code, i.products]));
  const total = overview.summary?.products ?? overview.products;
  return (
    <div className="space-y-5">
      {FINDING_GROUPS.map((group) => {
        const rows = overview.rules
          .filter(group.match)
          .map((rule) => ({ rule, products: counts.get(rule.code) ?? 0 }))
          .sort((a, b) => b.products - a.products);
        return (
          <Card key={group.title} title={`${group.title} (${rows.filter((r) => r.products > 0).length} of ${rows.length} checks found something)`}>
            <p className="px-4 pt-3 text-sm text-slate-500 dark:text-slate-400">{group.note}</p>
            <div className="overflow-x-auto">
              <table className="mt-2 w-full text-sm">
                <thead className="text-left text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2 font-medium">Finding</th>
                    <th className="px-3 py-2 text-right font-medium">Products</th>
                    <th className="px-3 py-2 text-right font-medium">Share</th>
                    <th className="px-4 py-2 font-medium">What to do</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.map(({ rule, products }) => (
                    <tr key={rule.code} className={products === 0 ? 'text-slate-400' : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'}>
                      <td className="px-4 py-2.5 align-top">
                        {products > 0 ? (
                          <button type="button" onClick={() => openProducts({ issue: rule.code })} className="text-left font-medium text-slate-800 underline-offset-2 hover:underline dark:text-slate-100">
                            {rule.label}
                          </button>
                        ) : (
                          rule.label
                        )}
                        <span className="ml-2 align-middle">{products > 0 ? <ImpactBadge rule={rule} /> : null}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right align-top tabular-nums">{fmtInt(products)}</td>
                      <td className="px-3 py-2.5 text-right align-top tabular-nums">{products ? fmtPct(products, total) : '-'}</td>
                      <td className="max-w-xl px-4 py-2.5 align-top text-slate-600 dark:text-slate-300">{rule.fix}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
