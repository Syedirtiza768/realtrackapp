import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, ExternalLink, RefreshCw, Upload } from 'lucide-react';
import { fetchWithAuth } from '../../lib/authApi';
import { useAuth } from '../auth/AuthContext';
import WorkspacePageHeader from '../layout/WorkspacePageHeader';
import { Badge } from '../ui/badge';
import { EmptyState, ErrorState, LoadingPlaceholder } from '../ui/StatusBlock';

/* ── API shape (backend: fashion-insights/fashion-insights.service.ts) ── */

type Dim = { name: string; active: number; avgPriceUsd: number | null; sold: number; salesUsd: number; sellThrough: number | null };

type Account = {
    key: string;
    sellerId: string;
    marketplace: string;
    marketplaceLabel: string;
    storeName: string | null;
    activeListings: number;
    endedListings: number;
    activeValue: number;
    currency: string | null;
    activeValueUsd: number;
    avgPriceUsd: number | null;
    soldUnits: number;
    sellThrough: number | null;
    orders: number;
    cancelled: number;
    returns: number;
    awaitingShipment: number;
    salesUsd: number;
    itemSalesUsd: number;
    feesUsd: number;
    feeBaseUsd: number;
    feeOrders: number;
    profitUsd: number;
    profitOrders: number;
    refundsUsd: number;
    avgOrderUsd: number | null;
    lastOrderAt: string | null;
    sync: {
        status: string | null;
        lastSyncAt: string | null;
        listingsSyncedTo: string | null;
        ordersSyncedTo: string | null;
        baselineAt: string | null;
        error: string | null;
        connected: boolean;
    };
};

type Insights = {
    generatedAt: string;
    period: { days: number; from: string | null; bucket: 'day' | 'week' | 'month' };
    account: string;
    fx: { perUsd: Record<string, number>; fromEnv: string[] };
    sync: { lastSyncAt: string | null; cron: string; disabled: boolean };
    totals: Omit<Account, 'key' | 'sellerId' | 'marketplace' | 'marketplaceLabel' | 'storeName' | 'currency' | 'activeValue' | 'avgPriceUsd' | 'lastOrderAt' | 'sync'> & {
        accounts: number;
        feeRate: number | null;
    };
    accounts: Account[];
    trend: { bucket: string; orders: number; units: number; salesUsd: number; profitUsd: number }[];
    dimensions: Record<'brands' | 'productTypes' | 'departments' | 'categories' | 'conditions' | 'sizes' | 'colors', Dim[]>;
    priceBands: { label: string; active: number; sold: number }[];
    listingAge: { label: string; active: number; lowViews: number; watched: number }[];
    stockLocations: { country: string; active: number }[];
    quality: {
        active: number;
        missingBrand: number;
        missingSize: number;
        missingColor: number;
        missingDepartment: number;
        missingType: number;
        missingSku: number;
        fewPhotos: number;
        lowViews: number;
        staleChecked: number;
        avgSpecifics: number | null;
        avgPhotos: number | null;
    };
    orderStatuses: { status: string; label: string; orders: number; salesUsd: number }[];
    shipTo: { states: { state: string; country: string | null; orders: number }[]; countries: { country: string; orders: number }[] };
    buyers: { buyers: number; repeat: number };
    recentSales: {
        orderedAt: string;
        account: string;
        orderId: string;
        itemId: string | null;
        title: string | null;
        sku: string | null;
        brand: string | null;
        amount: number;
        currency: string;
        profit: number | null;
        fee: number | null;
        status: string;
        statusLabel: string;
        returnStatus: string | null;
        source: string;
        url: string | null;
    }[];
    data: { listings: Record<string, number>; orders: Record<string, number>; earliestOrderAt: string | null };
    imports: {
        id: string;
        fileName: string;
        kind: string | null;
        sellers: string | null;
        marketplaces: string | null;
        rows: number;
        skipped: number;
        ended: number;
        exportedAt: string | null;
        status: string;
        error: string | null;
        startedAt: string;
        finishedAt: string | null;
    }[];
};

const PERIODS: { days: number; label: string }[] = [
    { days: 30, label: '30 days' },
    { days: 90, label: '90 days' },
    { days: 180, label: '6 months' },
    { days: 365, label: '12 months' },
    { days: 0, label: 'All time' },
];

const DIMENSIONS: { key: keyof Insights['dimensions']; label: string; noun: string }[] = [
    { key: 'brands', label: 'Brands', noun: 'Brand' },
    { key: 'productTypes', label: 'Item types', noun: 'Type' },
    { key: 'categories', label: 'Categories', noun: 'Category' },
    { key: 'departments', label: 'Departments', noun: 'Department' },
    { key: 'sizes', label: 'Sizes', noun: 'Size' },
    { key: 'colors', label: 'Colours', noun: 'Colour' },
    { key: 'conditions', label: 'Condition', noun: 'Condition' },
];

const COUNTRY: Record<string, string> = { US: 'United States', GB: 'United Kingdom', AE: 'UAE', PK: 'Pakistan', DE: 'Germany', CA: 'Canada', AU: 'Australia', FR: 'France', IT: 'Italy', ES: 'Spain', IE: 'Ireland', NL: 'Netherlands', NO: 'Norway', MD: 'Moldova', MX: 'Mexico', CL: 'Chile', ZA: 'South Africa', '—': 'Unknown' };

/* ── Formatting ── */

const intFmt = new Intl.NumberFormat('en-US');
const compactFmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const num = (v: number) => intFmt.format(Math.round(v));
const usd = (v: number, compact = false) =>
    compact && Math.abs(v) >= 10_000
        ? `$${compactFmt.format(v)}`
        : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 }).format(v);
function money(v: number, currency: string) {
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(v);
    } catch {
        return `${v.toFixed(2)} ${currency}`;
    }
}
const pct = (v: number | null) => (v === null ? '—' : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);
function ago(iso: string | null): string {
    if (!iso) return 'never';
    const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} h ago`;
    return `${Math.round(hours / 24)} days ago`;
}
const dateFmt = (iso: string, withTime = false) =>
    new Date(iso).toLocaleString('en-GB', withTime ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', year: 'numeric' });

/* ── Building blocks ── */

function Section({ title, description, children, action }: { title: string; description?: string; children: React.ReactNode; action?: React.ReactNode }) {
    return (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <h2 className="font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
                    {description ? <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{description}</p> : null}
                </div>
                {action}
            </div>
            <div className="mt-4">{children}</div>
        </section>
    );
}

function StatTile({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: 'warn' }) {
    return (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
            <p className={`mt-1 text-2xl font-semibold tabular-nums ${tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-900 dark:text-slate-100'}`}>{value}</p>
            {detail ? <p className="mt-1 text-xs text-slate-500 dark:text-slate-400" title={detail}>{detail}</p> : null}
        </div>
    );
}

/** Horizontal magnitude bars: one hue, value label on every row, hover detail. */
function BarList({ rows, ariaLabel, labelWidth = '9rem' }: { rows: { key: string; label: string; value: number; valueLabel: string; hint?: string }[]; ariaLabel: string; labelWidth?: string }) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    if (!rows.length) return <p className="text-sm text-slate-500">Nothing yet.</p>;
    return (
        <ul className="space-y-2" aria-label={ariaLabel}>
            {rows.map((r) => (
                <li key={r.key} className="grid items-center gap-3 text-sm" style={{ gridTemplateColumns: `minmax(3rem, ${labelWidth}) minmax(3rem, 1fr) minmax(2.5rem, auto)` }} title={r.hint ?? `${r.label}: ${r.valueLabel}`}>
                    <span className="truncate text-slate-700 dark:text-slate-300">{r.label}</span>
                    <span className="h-3 rounded-sm bg-slate-100 dark:bg-slate-800" aria-hidden="true">
                        <span className="block h-3 rounded-r" style={{ width: `${r.value > 0 ? Math.max(1.5, (r.value / max) * 100) : 0}%`, backgroundColor: 'var(--brand-primary)' }} />
                    </span>
                    <span className="text-right tabular-nums text-slate-900 dark:text-slate-100">{r.valueLabel}</span>
                </li>
            ))}
        </ul>
    );
}

/** Sales per period bucket: single-series columns with a hover readout. */
function TrendChart({ points, bucket }: { points: Insights['trend']; bucket: Insights['period']['bucket'] }) {
    const [hover, setHover] = useState<number | null>(null);
    if (!points.length) return <EmptyState title="No orders in this period" />;
    const max = Math.max(1, ...points.map((p) => p.salesUsd));
    const label = (iso: string) =>
        new Date(iso).toLocaleDateString('en-GB', bucket === 'month' ? { month: 'short', year: '2-digit', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const shown = hover ?? points.length - 1;
    const p = points[shown];
    const ticks = [max, max / 2, 0];
    return (
        <div>
            <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm" aria-live="polite">
                <span className="font-medium text-slate-900 dark:text-slate-100">
                    {bucket === 'week' ? 'Week of ' : ''}
                    {label(p.bucket)}
                </span>
                <span className="tabular-nums text-slate-700 dark:text-slate-300">≈ {usd(p.salesUsd)} sales</span>
                <span className="tabular-nums text-slate-500">{num(p.orders)} orders · {num(p.units)} items</span>
                {p.profitUsd ? <span className="tabular-nums text-slate-500">≈ {usd(p.profitUsd)} profit (3Dsellers)</span> : null}
            </div>
            <div className="flex gap-2">
                <div className="flex h-48 flex-col justify-between py-0.5 text-right text-[11px] tabular-nums text-slate-400" aria-hidden="true">
                    {ticks.map((t) => (
                        <span key={t}>{usd(t, true)}</span>
                    ))}
                </div>
                <div className="relative h-48 flex-1 border-b border-slate-200 dark:border-slate-700" onMouseLeave={() => setHover(null)}>
                    <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-slate-100 dark:border-slate-800" />
                    <div className="absolute inset-0 flex items-end" style={{ gap: points.length > 60 ? 1 : 2 }} role="img" aria-label={`Sales per ${bucket}`}>
                        {points.map((pt, i) => (
                            <button
                                key={pt.bucket}
                                type="button"
                                className="group relative flex h-full min-w-0 flex-1 items-end focus:outline-none"
                                onMouseEnter={() => setHover(i)}
                                onFocus={() => setHover(i)}
                                aria-label={`${label(pt.bucket)}: about ${usd(pt.salesUsd)} from ${pt.orders} orders`}
                            >
                                <span
                                    className="block w-full rounded-t-[4px] transition-opacity"
                                    style={{
                                        height: `${pt.salesUsd > 0 ? Math.max(1.5, (pt.salesUsd / max) * 100) : 0}%`,
                                        backgroundColor: 'var(--brand-primary)',
                                        opacity: hover === null || hover === i ? 1 : 0.45,
                                    }}
                                />
                            </button>
                        ))}
                    </div>
                </div>
            </div>
            <div className="ml-12 mt-1 flex justify-between text-[11px] text-slate-400">
                <span>{label(points[0].bucket)}</span>
                {points.length > 2 ? <span>{label(points[Math.floor(points.length / 2)].bucket)}</span> : null}
                <span>{label(points[points.length - 1].bucket)}</span>
            </div>
        </div>
    );
}

function SyncBadge({ account }: { account: Account }) {
    const s = account.sync;
    if (!s.connected && !s.lastSyncAt) return <Badge variant="secondary">Baseline only</Badge>;
    if (s.status === 'ok') return <Badge variant="success">Live · {ago(s.lastSyncAt)}</Badge>;
    if (s.status === 'not_connected') return <Badge variant="warning">Reconnect store</Badge>;
    if (s.status === 'failed') return <Badge variant="destructive">Sync failed</Badge>;
    return <Badge variant="secondary">Waiting for first sync</Badge>;
}

/* ── Baseline upload ── */

type UploadState = { name: string; status: 'waiting' | 'uploading' | 'done' | 'failed'; message?: string };

function BaselineUpload({ onDone }: { onDone: () => void }) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [items, setItems] = useState<UploadState[]>([]);
    const busy = items.some((i) => i.status === 'uploading' || i.status === 'waiting');

    const upload = async (files: File[]) => {
        // Listings before orders, so order lines find their listing's brand right away.
        const ordered = [...files].sort((a, b) => Number(a.name.startsWith('orders')) - Number(b.name.startsWith('orders')));
        setItems(ordered.map((f) => ({ name: f.name, status: 'waiting' })));
        for (let i = 0; i < ordered.length; i++) {
            const file = ordered[i];
            setItems((prev) => prev.map((x, j) => (j === i ? { ...x, status: 'uploading' } : x)));
            const body = new FormData();
            body.append('file', file);
            body.append('exportedAt', new Date(file.lastModified).toISOString());
            try {
                const r = await fetchWithAuth<{ kind: string; rows: number; skipped: number; ended: number; sellers: string[] }>('/api/fashion/insights/import', { method: 'POST', body });
                const msg = `${num(r.rows)} ${r.kind === 'orders' ? 'order lines' : 'listings'} · ${r.sellers.join(', ')}${r.skipped ? ` · ${r.skipped} skipped` : ''}${r.ended ? ` · ${num(r.ended)} no longer active` : ''}`;
                setItems((prev) => prev.map((x, j) => (j === i ? { ...x, status: 'done', message: msg } : x)));
            } catch (err) {
                setItems((prev) => prev.map((x, j) => (j === i ? { ...x, status: 'failed', message: err instanceof Error ? err.message : 'Upload failed' } : x)));
            }
        }
        onDone();
    };

    return (
        <div>
            <div className="flex flex-wrap items-center gap-3">
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => inputRef.current?.click()}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium disabled:opacity-60"
                    style={{ backgroundColor: 'var(--brand-primary)', color: 'var(--brand-primary-fg)' }}
                >
                    <Upload size={15} aria-hidden="true" />
                    {busy ? 'Loading…' : 'Load 3Dsellers files'}
                </button>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                    Select the listings_*_active/ended.csv and orders_*_all.csv files together. Loading again replaces older figures. Buyer names, addresses and phone numbers in the order files are not stored.
                </p>
                <input
                    ref={inputRef}
                    type="file"
                    accept=".csv,text/csv"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = '';
                        if (files.length) void upload(files);
                    }}
                />
            </div>
            {items.length ? (
                <ul className="mt-3 space-y-1 text-sm" aria-live="polite">
                    {items.map((i) => (
                        <li key={i.name} className="flex flex-wrap items-center gap-2">
                            {i.status === 'done' ? (
                                <CheckCircle2 size={15} className="text-emerald-600" aria-hidden="true" />
                            ) : i.status === 'failed' ? (
                                <AlertTriangle size={15} className="text-red-600" aria-hidden="true" />
                            ) : (
                                <RefreshCw size={15} className={`text-slate-400 ${i.status === 'uploading' ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                            )}
                            <span className="font-medium text-slate-800 dark:text-slate-200">{i.name}</span>
                            <span className={i.status === 'failed' ? 'text-red-600' : 'text-slate-500'}>{i.message ?? (i.status === 'uploading' ? 'loading…' : 'waiting')}</span>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

/* ── Page ── */

export default function FashionInsightsPage() {
    const { permissions } = useAuth();
    const canManage = permissions.includes('fashion.import');
    const [days, setDays] = useState(90);
    const [account, setAccount] = useState('all');
    const [dimension, setDimension] = useState<keyof Insights['dimensions']>('brands');
    const [data, setData] = useState<Insights | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [syncing, setSyncing] = useState(false);
    const [syncMessage, setSyncMessage] = useState('');

    const load = useCallback(() => {
        setLoading(true);
        setError('');
        fetchWithAuth<Insights>(`/api/fashion/insights?days=${days}&account=${encodeURIComponent(account)}`)
            .then(setData)
            .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load Fashion insights'))
            .finally(() => setLoading(false));
    }, [days, account]);

    useEffect(() => {
        load();
    }, [load]);

    // Orders arrive every minute; refresh the page's figures every 5 minutes while it is open.
    useEffect(() => {
        const timer = window.setInterval(load, 5 * 60_000);
        return () => window.clearInterval(timer);
    }, [load]);

    const syncNow = async () => {
        setSyncing(true);
        setSyncMessage('');
        try {
            const r = await fetchWithAuth<{ results: { sellerId: string; status: string; listingChanges: number; orderLines: number; error?: string }[] }>('/api/fashion/insights/sync', { method: 'POST' });
            const failed = r.results.filter((x) => x.status !== 'ok');
            setSyncMessage(
                r.results.length
                    ? `Synced ${r.results.length} seller${r.results.length === 1 ? '' : 's'}: ${num(r.results.reduce((t, x) => t + x.listingChanges, 0))} listing changes, ${num(r.results.reduce((t, x) => t + x.orderLines, 0))} order lines.${failed.length ? ` ${failed.map((f) => `${f.sellerId}: ${f.error ?? f.status}`).join('; ')}` : ''}`
                    : 'No connected Fashion eBay stores were found.',
            );
            load();
        } catch (err) {
            setSyncMessage(err instanceof Error ? err.message : 'Sync failed');
        } finally {
            setSyncing(false);
        }
    };

    const t = data?.totals;
    const accountLabel = useCallback(
        (key: string) => {
            const a = data?.accounts.find((x) => x.key === key);
            if (!a) return key;
            return `${a.storeName ?? a.sellerId} · ${a.marketplaceLabel}`;
        },
        [data],
    );
    const hasData = Boolean(data && (data.accounts.length || data.imports.length));
    const dimRows = data?.dimensions[dimension] ?? [];
    const dimMeta = DIMENSIONS.find((d) => d.key === dimension)!;
    const maxSold = Math.max(1, ...dimRows.map((r) => r.sold));
    const periodLabel = PERIODS.find((p) => p.days === days)?.label.toLowerCase() ?? `${days} days`;
    const liveSellers = useMemo(() => new Set((data?.accounts ?? []).filter((a) => a.sync.status === 'ok').map((a) => a.sellerId)).size, [data]);

    return (
        <div className="space-y-6">
            <WorkspacePageHeader
                eyebrow="Fashion"
                title="Sales insights"
                subtitle="Sales, profit, stock and listing health for every Fashion eBay store. Starts from the 3Dsellers export; after that, orders come in live from Omni's eBay order poll and listing changes are pulled from eBay every hour."
            />
            <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="fi-account">Store</label>
                <select
                    id="fi-account"
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    className="min-h-9 max-w-[16rem] rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                    <option value="all">All Fashion stores</option>
                    {(data?.accounts ?? []).map((a) => (
                        <option key={a.key} value={a.key}>
                            {accountLabel(a.key)}
                        </option>
                    ))}
                </select>
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900" role="group" aria-label="Period">
                    {PERIODS.map((p) => (
                        <button
                            key={p.days}
                            type="button"
                            onClick={() => setDays(p.days)}
                            aria-pressed={days === p.days}
                            className={`min-h-9 rounded-md px-2.5 text-sm font-medium ${days === p.days ? '' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'}`}
                            style={days === p.days ? { backgroundColor: 'var(--brand-primary)', color: 'var(--brand-primary-fg)' } : undefined}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>
                <button
                    type="button"
                    onClick={load}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                    <RefreshCw size={15} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />
                    Refresh
                </button>
            </div>

            {error ? <ErrorState message={error} onRetry={load} /> : null}
            {loading && !data ? <LoadingPlaceholder label="Loading Fashion insights" rows={6} /> : null}

            {data && !hasData ? (
                <Section title="Load the baseline" description="No Fashion sales data yet. Load the 3Dsellers export once; the connected stores keep it current from then on.">
                    {canManage ? <BaselineUpload onDone={load} /> : <p className="text-sm text-slate-500">Ask a Fashion administrator (Fashion import permission) to load the 3Dsellers export.</p>}
                </Section>
            ) : null}

            {data && t && hasData ? (
                <>
                    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1">
                            <Clock size={13} aria-hidden="true" />
                            Last eBay sync {ago(data.sync.lastSyncAt)}
                            {liveSellers ? ` · ${liveSellers} live seller${liveSellers === 1 ? '' : 's'}` : ''}
                            {data.sync.disabled ? ' (automatic sync is switched off)' : ''}
                        </span>
                        <span>Figures updated {ago(data.generatedAt)}</span>
                        <span title={Object.entries(data.fx.perUsd).map(([c, r]) => `1 USD = ${r} ${c}`).join(', ')}>USD totals are approximate (reference exchange rates)</span>
                        {data.data.earliestOrderAt ? <span>Orders on record since {dateFmt(data.data.earliestOrderAt)}</span> : null}
                    </p>
                    {syncMessage ? <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200" role="status">{syncMessage}</p> : null}

                    {/* Headline numbers */}
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
                        <StatTile label={`Sales · ${periodLabel}`} value={`≈ ${usd(t.salesUsd, true)}`} detail={`${num(t.orders - t.cancelled)} orders · avg ${t.avgOrderUsd !== null ? usd(t.avgOrderUsd) : '—'}`} />
                        <StatTile
                            label="Profit before cost of goods"
                            value={t.profitOrders ? `≈ ${usd(t.profitUsd, true)}` : '—'}
                            detail={t.profitOrders ? `3Dsellers figure, ${num(t.profitOrders)} of ${num(t.orders)} orders` : 'Only 3Dsellers orders carry profit'}
                        />
                        <StatTile label="eBay fees" value={t.feeOrders ? `≈ ${usd(t.feesUsd, true)}` : '—'} detail={t.feeRate !== null ? `${pct(t.feeRate)} of sales on ${num(t.feeOrders)} orders with a known fee` : 'No fee data in this period'} />
                        <StatTile label="Active listings" value={num(t.activeListings)} detail={`≈ ${usd(t.activeValueUsd, true)} listed · ${num(t.endedListings)} ended on record`} />
                        <StatTile label={`Sell-through · ${periodLabel}`} value={pct(t.sellThrough)} detail={`${num(t.soldUnits)} items sold vs ${num(t.activeListings)} still listed`} />
                        <StatTile
                            label="To ship · returns"
                            value={`${num(t.awaitingShipment)} · ${num(t.returns)}`}
                            tone={t.awaitingShipment ? 'warn' : undefined}
                            detail={`${num(t.cancelled)} cancelled · ≈ ${usd(t.refundsUsd)} refunded`}
                        />
                    </div>

                    <Section title="Sales over time" description={`Order value per ${data.period.bucket} (items, shipping and tax), cancelled orders excluded. Hover a column for orders and profit.`}>
                        <TrendChart points={data.trend} bucket={data.period.bucket} />
                    </Section>

                    {/* Stores */}
                    <Section title="Stores" description="Each eBay seller per marketplace. Live = orders and listing changes are flowing in from the connected Omni store.">
                        <div className="-mx-5 overflow-x-auto">
                            <table className="w-full min-w-[1100px] text-sm">
                                <thead className="border-y border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
                                    <tr>
                                        <th scope="col" className="px-5 py-2 font-medium">Store</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Data</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Active</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Listed value</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Sold</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Sell-through</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Orders</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Sales</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Fees</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Profit</th>
                                        <th scope="col" className="px-3 py-2 text-right font-medium">Avg order</th>
                                        <th scope="col" className="px-5 py-2 text-right font-medium">To ship</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {data.accounts.map((a) => (
                                        <tr key={a.key} className={`align-top hover:bg-slate-50/60 dark:hover:bg-slate-800/40 ${data.account !== 'all' && data.account !== a.key ? 'opacity-50' : ''}`}>
                                            <td className="px-5 py-3">
                                                <button type="button" className="text-left font-medium text-slate-900 hover:underline dark:text-slate-100" onClick={() => setAccount(a.key === account ? 'all' : a.key)}>
                                                    {a.storeName ?? a.sellerId}
                                                </button>
                                                <div className="text-xs text-slate-500">
                                                    {a.sellerId} · {a.marketplaceLabel}
                                                </div>
                                            </td>
                                            <td className="px-3 py-3" title={a.sync.error ?? undefined}>
                                                <SyncBadge account={a} />
                                                {a.sync.baselineAt ? <div className="mt-1 text-xs text-slate-500">Baseline {dateFmt(a.sync.baselineAt)}</div> : null}
                                            </td>
                                            <td className="px-3 py-3 text-right tabular-nums">{num(a.activeListings)}</td>
                                            <td className="px-3 py-3 text-right tabular-nums">
                                                <div>≈ {usd(a.activeValueUsd, true)}</div>
                                                {a.currency && a.currency !== 'USD' ? <div className="text-xs text-slate-500">{money(a.activeValue, a.currency)}</div> : null}
                                            </td>
                                            <td className="px-3 py-3 text-right tabular-nums">{num(a.soldUnits)}</td>
                                            <td className="px-3 py-3 text-right tabular-nums">{pct(a.sellThrough)}</td>
                                            <td className="px-3 py-3 text-right tabular-nums">
                                                <div>{num(a.orders)}</div>
                                                {a.cancelled || a.returns ? <div className="text-xs text-slate-500">{a.cancelled} cancelled · {a.returns} returns</div> : null}
                                            </td>
                                            <td className="px-3 py-3 text-right tabular-nums">{a.salesUsd ? `≈ ${usd(a.salesUsd)}` : '—'}</td>
                                            <td className="px-3 py-3 text-right tabular-nums">
                                                <div>{a.feeOrders ? `≈ ${usd(a.feesUsd)}` : '—'}</div>
                                                {a.feeBaseUsd ? <div className="text-xs text-slate-500">{pct((a.feesUsd / a.feeBaseUsd) * 100)}</div> : null}
                                            </td>
                                            <td className="px-3 py-3 text-right tabular-nums">{a.profitOrders ? `≈ ${usd(a.profitUsd)}` : '—'}</td>
                                            <td className="px-3 py-3 text-right tabular-nums">{a.avgOrderUsd !== null ? usd(a.avgOrderUsd) : '—'}</td>
                                            <td className="px-5 py-3 text-right tabular-nums">{a.awaitingShipment ? <span className="font-semibold text-amber-700 dark:text-amber-400">{a.awaitingShipment}</span> : '0'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Section>

                    {/* What sells */}
                    <Section
                        title="What sells"
                        description={`Items sold in the ${periodLabel === 'all time' ? 'whole record' : `last ${periodLabel}`} (orders, plus sold listings from the export) against what is still listed. Sell-through = sold ÷ (sold + still listed).`}
                        action={
                            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Group by">
                                {DIMENSIONS.map((d) => (
                                    <button
                                        key={d.key}
                                        type="button"
                                        role="tab"
                                        aria-selected={dimension === d.key}
                                        onClick={() => setDimension(d.key)}
                                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${dimension === d.key ? '' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'}`}
                                        style={dimension === d.key ? { backgroundColor: 'var(--brand-primary)', color: 'var(--brand-primary-fg)' } : undefined}
                                    >
                                        {d.label}
                                    </button>
                                ))}
                            </div>
                        }
                    >
                        {dimRows.length ? (
                            <div className="-mx-5 overflow-x-auto">
                                <table className="w-full min-w-[760px] text-sm">
                                    <thead className="border-y border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
                                        <tr>
                                            <th scope="col" className="px-5 py-2 font-medium">{dimMeta.noun}</th>
                                            <th scope="col" className="w-[30%] px-3 py-2 font-medium">Sold</th>
                                            <th scope="col" className="px-3 py-2 text-right font-medium">Sales</th>
                                            <th scope="col" className="px-3 py-2 text-right font-medium">Still listed</th>
                                            <th scope="col" className="px-3 py-2 text-right font-medium">Avg list price</th>
                                            <th scope="col" className="px-5 py-2 text-right font-medium">Sell-through</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                        {dimRows.map((r) => (
                                            <tr key={r.name}>
                                                <td className="max-w-[16rem] truncate px-5 py-2 font-medium text-slate-800 dark:text-slate-200" title={r.name}>{r.name}</td>
                                                <td className="px-3 py-2">
                                                    <div className="flex items-center gap-2">
                                                        <span className="h-2.5 flex-1 rounded-sm bg-slate-100 dark:bg-slate-800" aria-hidden="true">
                                                            <span className="block h-2.5 rounded-r" style={{ width: `${r.sold ? Math.max(2, (r.sold / maxSold) * 100) : 0}%`, backgroundColor: 'var(--brand-primary)' }} />
                                                        </span>
                                                        <span className="w-10 text-right tabular-nums">{num(r.sold)}</span>
                                                    </div>
                                                </td>
                                                <td className="px-3 py-2 text-right tabular-nums">{r.salesUsd ? `≈ ${usd(r.salesUsd)}` : '—'}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{num(r.active)}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{r.avgPriceUsd !== null ? usd(r.avgPriceUsd) : '—'}</td>
                                                <td className="px-5 py-2 text-right tabular-nums">{pct(r.sellThrough)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <EmptyState title="Nothing sold or listed for this view" />
                        )}
                    </Section>

                    <div className="grid gap-4 lg:grid-cols-2">
                        <Section title="Sell-through by price" description="Share of items in each list-price band (in USD) that sold. Hover for counts.">
                            <BarList
                                ariaLabel="Sell-through by price band"
                                labelWidth="6rem"
                                rows={data.priceBands.map((b) => {
                                    const st = b.active + b.sold ? (b.sold / (b.active + b.sold)) * 100 : 0;
                                    return { key: b.label, label: b.label, value: st, valueLabel: pct(b.active + b.sold ? st : null), hint: `${b.label}: ${num(b.sold)} sold, ${num(b.active)} still listed` };
                                })}
                            />
                        </Section>
                        <Section title="Days since listed or relisted" description="Active listings by the start of their current listing (eBay restarts it on every relist). Hover for Low Views tags and watchers.">
                            <BarList
                                ariaLabel="Active listings by days since listed or relisted"
                                labelWidth="7rem"
                                rows={data.listingAge.map((b) => ({
                                    key: b.label,
                                    label: b.label,
                                    value: b.active,
                                    valueLabel: num(b.active),
                                    hint: `${b.label}: ${num(b.active)} active · ${num(b.lowViews)} tagged Low Views · ${num(b.watched)} with watchers`,
                                }))}
                            />
                        </Section>
                    </div>

                    <div className="grid gap-4 lg:grid-cols-3">
                        <Section title="Order status" description={`Orders placed in the ${periodLabel === 'all time' ? 'whole record' : `last ${periodLabel}`}, by where they stand on eBay.`}>
                            <BarList
                                ariaLabel="Orders by status"
                                labelWidth="8rem"
                                rows={data.orderStatuses.map((s) => ({ key: s.status, label: s.label, value: s.orders, valueLabel: num(s.orders), hint: `${s.label}: ${num(s.orders)} orders, ≈ ${usd(s.salesUsd)}` }))}
                            />
                            <p className="mt-3 text-xs text-slate-500">
                                {num(data.buyers.buyers)} buyers · {num(data.buyers.repeat)} bought more than once ({pct(data.buyers.buyers ? (data.buyers.repeat / data.buyers.buyers) * 100 : null)})
                            </p>
                        </Section>
                        <Section title="Where buyers are" description="Top ship-to states and countries.">
                            <BarList ariaLabel="Orders by ship-to state" labelWidth="5rem" rows={data.shipTo.states.map((s) => ({ key: `${s.country}-${s.state}`, label: s.state, value: s.orders, valueLabel: num(s.orders) }))} />
                            {data.shipTo.countries.length > 1 ? (
                                <p className="mt-3 text-xs text-slate-500">{data.shipTo.countries.map((c) => `${COUNTRY[c.country] ?? c.country} ${c.orders}`).join(' · ')}</p>
                            ) : null}
                        </Section>
                        <Section title="Where the stock is" description="Active listings by item location.">
                            <BarList ariaLabel="Active listings by item location" labelWidth="7rem" rows={data.stockLocations.map((s) => ({ key: s.country, label: COUNTRY[s.country] ?? s.country, value: s.active, valueLabel: num(s.active) }))} />
                        </Section>
                    </div>

                    <Section title="Listing health" description="Active listings missing what Fashion buyers filter on, or flagged by the 3Dsellers tags.">
                        <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
                            {[
                                ['No brand', data.quality.missingBrand],
                                ['No size', data.quality.missingSize],
                                ['No colour', data.quality.missingColor],
                                ['No department', data.quality.missingDepartment],
                                ['No item type', data.quality.missingType],
                                ['Under 3 photos', data.quality.fewPhotos],
                                ['Tagged Low Views', data.quality.lowViews],
                                ['Tagged stale check', data.quality.staleChecked],
                                ['No SKU', data.quality.missingSku],
                            ].map(([label, value]) => (
                                <div key={label as string}>
                                    <dt className="text-sm text-slate-500">{label}</dt>
                                    <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                                        {num(value as number)}
                                        <span className="ml-1 text-xs font-normal text-slate-500">{data.quality.active ? pct(((value as number) / data.quality.active) * 100) : ''}</span>
                                    </dd>
                                </div>
                            ))}
                            <div>
                                <dt className="text-sm text-slate-500">Avg photos · specifics</dt>
                                <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                                    {data.quality.avgPhotos ?? '—'} · {data.quality.avgSpecifics ?? '—'}
                                </dd>
                            </div>
                        </dl>
                    </Section>

                    <Section title="Latest sales" description="The 25 most recent order lines (all periods).">
                        {data.recentSales.length ? (
                            <div className="-mx-5 overflow-x-auto">
                                <table className="w-full min-w-[960px] text-sm">
                                    <thead className="border-y border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
                                        <tr>
                                            <th scope="col" className="px-5 py-2 font-medium">When</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Item</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Store</th>
                                            <th scope="col" className="px-3 py-2 text-right font-medium">Price</th>
                                            <th scope="col" className="px-3 py-2 text-right font-medium">Fee</th>
                                            <th scope="col" className="px-3 py-2 text-right font-medium">Profit</th>
                                            <th scope="col" className="px-5 py-2 font-medium">Status</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                        {data.recentSales.map((s) => (
                                            <tr key={`${s.orderId}-${s.itemId}`} className="align-top">
                                                <td className="whitespace-nowrap px-5 py-2 text-slate-600 dark:text-slate-300">{dateFmt(s.orderedAt, true)}</td>
                                                <td className="max-w-[22rem] px-3 py-2">
                                                    <div className="truncate font-medium text-slate-800 dark:text-slate-200" title={s.title ?? undefined}>
                                                        {s.url ? (
                                                            <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
                                                                {s.title ?? s.itemId}
                                                                <ExternalLink size={12} aria-hidden="true" />
                                                            </a>
                                                        ) : (
                                                            (s.title ?? s.itemId)
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-slate-500">{[s.brand, s.sku].filter(Boolean).join(' · ')}</div>
                                                </td>
                                                <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-600 dark:text-slate-300">{accountLabel(s.account)}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{money(s.amount, s.currency)}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{s.fee !== null ? money(s.fee, s.currency) : '—'}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{s.profit !== null ? money(s.profit, s.currency) : '—'}</td>
                                                <td className="px-5 py-2">
                                                    <span className="text-slate-700 dark:text-slate-200">{s.statusLabel}</span>
                                                    {s.returnStatus ? <div className="text-xs text-amber-700 dark:text-amber-400">Return requested</div> : null}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <EmptyState title="No sales yet" />
                        )}
                    </Section>

                    <Section
                        title="Data and sync"
                        description="Where these figures come from. The 3Dsellers export is the starting point; connected stores add every change since."
                        action={
                            canManage ? (
                                <button
                                    type="button"
                                    onClick={() => void syncNow()}
                                    disabled={syncing}
                                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                    <RefreshCw size={15} className={syncing ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />
                                    {syncing ? 'Syncing…' : 'Sync from eBay now'}
                                </button>
                            ) : null
                        }
                    >
                        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                            <div>
                                <dt className="text-slate-500">Listings from 3Dsellers · kept live by eBay</dt>
                                <dd className="mt-1 font-semibold tabular-nums">
                                    {num(data.data.listings['3dsellers'] ?? 0)} · {num(data.data.listings.ebay ?? 0)}
                                </dd>
                            </div>
                            <div>
                                <dt className="text-slate-500">Order lines: export only · live only · both</dt>
                                <dd className="mt-1 font-semibold tabular-nums">
                                    {num(data.data.orders['3dsellers'] ?? 0)} · {num(data.data.orders.omni ?? 0)} · {num(data.data.orders.both ?? 0)}
                                </dd>
                            </div>
                            <div>
                                <dt className="text-slate-500">Automatic eBay sync</dt>
                                <dd className="mt-1 font-semibold">{data.sync.disabled ? 'Off' : 'Every hour'} · last {ago(data.sync.lastSyncAt)}</dd>
                            </div>
                            <div>
                                <dt className="text-slate-500">Orders</dt>
                                <dd className="mt-1 font-semibold">Live (every minute, from Omni)</dd>
                            </div>
                        </dl>
                        {data.accounts.some((a) => a.sync.error) ? (
                            <ul className="mt-4 space-y-1 text-sm text-amber-800 dark:text-amber-300">
                                {[...new Map(data.accounts.filter((a) => a.sync.error).map((a) => [a.sellerId, a])).values()].map((a) => (
                                    <li key={a.sellerId} className="flex gap-1.5">
                                        <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                                        <span>
                                            <strong>{a.storeName ?? a.sellerId}:</strong> {a.sync.error}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                        {canManage ? (
                            <div className="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800">
                                <h3 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-200">Reload a 3Dsellers export</h3>
                                <BaselineUpload onDone={load} />
                            </div>
                        ) : null}
                        {data.imports.length ? (
                            <details className="mt-4">
                                <summary className="cursor-pointer text-sm font-medium text-slate-700 dark:text-slate-300">Loaded files ({data.imports.length})</summary>
                                <ul className="mt-2 space-y-1 text-xs text-slate-600 dark:text-slate-400">
                                    {data.imports.map((i) => (
                                        <li key={i.id}>
                                            <span className="font-medium">{i.fileName}</span> · {i.status === 'completed' ? `${num(i.rows)} rows${i.ended ? `, ${num(i.ended)} ended` : ''}` : `${i.status}${i.error ? `: ${i.error}` : ''}`} · loaded {dateFmt(i.startedAt, true)}
                                            {i.exportedAt ? ` · exported ${dateFmt(i.exportedAt, true)}` : ''}
                                        </li>
                                    ))}
                                </ul>
                            </details>
                        ) : null}
                    </Section>
                </>
            ) : null}
        </div>
    );
}
