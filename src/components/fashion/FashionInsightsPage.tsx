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

type StoreDim = { name: string; sold: number; salesUsd: number; active: number };
type StoreView = {
    brands: StoreDim[];
    types: StoreDim[];
    health: {
        inStock: number;
        outOfStock: number;
        noBrand: number;
        noSize: number;
        noColor: number;
        fewPhotos: number;
        lowViews: number;
        watched: number;
        new7d: number;
        avgPriceUsd: number | null;
        medianAgeDays: number | null;
    } | null;
    locations: { country: string; active: number }[];
    recent: { orderedAt: string; orderId: string; itemId: string | null; title: string | null; sku: string | null; amount: number; currency: string; profit: number | null; status: string; statusLabel: string; url: string | null }[];
};

type ProfitFigures = {
    orders: number;
    salesUsd: number;
    feesUsd: number;
    estFeesUsd: number;
    feeRate: number | null;
    recordedProfitUsd: number;
    recordedOrders: number;
    estProfitUsd: number;
    estimatedOrders: number;
    margin: number | null;
    profitPerOrderUsd: number | null;
    lossOrders: number;
    lossUsd: number;
    refundedOrders: number;
    refundedUsd: number;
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
    profitability: {
        totals: ProfitFigures & {
            allFeesUsd: number;
            profitUsd: number | null;
            otherCostsUsd: number | null;
        };
        accounts: (ProfitFigures & { key: string; profitUsd: number; otherCostsUsd: number | null })[];
        brands: { name: string; units: number; salesUsd: number; margin: number | null; profitUsd: number | null; profitPerItemUsd: number | null; lossOrders: number }[];
    };
    skus: {
        activeSkus: number;
        activeListings: number;
        listingsPerSku: number | null;
        byStoreCount: { one: number; two: number; threePlus: number };
        priceDiffers: number;
        uniqueValueUsd: number;
        listedValueUsd: number;
        soldSkus: number;
        soldUnits: number;
        soldSalesUsd: number;
        soldSharedSkus: number;
        sellThrough: number | null;
        soldStillListed: number;
        noSkuListings: number;
        outOfStockListings: number;
        stores: { key: string; skus: number; exclusive: number; shared: number; soldSkus: number; soldUnits: number; soldShared: number }[];
        stillListed: { sku: string; title: string | null; url: string | null; lastSoldAt: string; soldOn: string[]; listedOn: string[]; listings: number }[];
    };
    storeViews: Record<string, StoreView>;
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
                {p.profitUsd ? <span className="tabular-nums text-slate-500">≈ {usd(p.profitUsd)} recorded profit</span> : null}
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
    if (!s.connected && !s.lastSyncAt) return <Badge variant="secondary">Not connected</Badge>;
    if (s.status === 'ok') return <Badge variant="success">Live · {ago(s.lastSyncAt)}</Badge>;
    if (s.status === 'not_connected') return <Badge variant="warning">Reconnect store</Badge>;
    if (s.status === 'failed') return <Badge variant="destructive">Sync failed</Badge>;
    return <Badge variant="secondary">Waiting for first sync</Badge>;
}

/* ── Profitability ── */

const th = 'px-3 py-2 text-right font-medium';
const td = 'px-3 py-2 text-right tabular-nums';
const tableHead = 'border-y border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400';

function MiniStat({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: 'warn' }) {
    return (
        <div>
            <dt className="text-sm text-slate-500 dark:text-slate-400">{label}</dt>
            <dd className={`mt-1 text-xl font-semibold tabular-nums ${tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-900 dark:text-slate-100'}`}>{value}</dd>
            {detail ? <dd className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{detail}</dd> : null}
        </div>
    );
}

function ProfitabilitySection({ data, periodLabel, accountLabel }: { data: Insights; periodLabel: string; accountLabel: (key: string) => string }) {
    const p = data.profitability;
    const t = p.totals;
    if (!t.orders) {
        return (
            <Section title="Profitability" description="Where each sales dollar goes.">
                <EmptyState title="No kept orders in this period" />
            </Section>
        );
    }
    const parts =
        t.profitUsd !== null
            ? [
                  { key: 'profit', label: 'Profit', value: Math.max(0, t.profitUsd), color: 'var(--brand-primary)' },
                  { key: 'fees', label: 'eBay fees', value: t.allFeesUsd, color: '#64748b' },
                  { key: 'other', label: 'Shipping, item cost and tax', value: t.otherCostsUsd ?? 0, color: '#cbd5e1' },
              ]
            : [];
    const whole = parts.reduce((s, x) => s + x.value, 0) || 1;
    return (
        <Section
            title="Profitability"
            description={`Orders placed in the ${periodLabel === 'all time' ? 'whole record' : `last ${periodLabel}`} that were not cancelled or refunded. Hover the bar for amounts.`}
        >
            <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
                <MiniStat label="Sales kept" value={`≈ ${usd(t.salesUsd, true)}`} detail={`${num(t.orders)} orders`} />
                <MiniStat label="eBay fees" value={`≈ ${usd(t.allFeesUsd, true)}`} detail={t.feeRate !== null ? `${pct(t.feeRate)} of sales` : undefined} />
                <MiniStat label="Shipping, item cost, tax" value={t.otherCostsUsd !== null ? `≈ ${usd(t.otherCostsUsd, true)}` : '—'} detail="what is left between sales, fees and profit" />
                <MiniStat label="Profit" value={t.profitUsd !== null ? `≈ ${usd(t.profitUsd, true)}` : '—'} detail={t.margin !== null ? `${pct(t.margin)} margin` : undefined} />
                <MiniStat label="Profit per order" value={t.profitPerOrderUsd !== null ? usd(t.profitPerOrderUsd) : '—'} />
                <MiniStat
                    label="Loss-making · refunded"
                    value={`${num(t.lossOrders)} · ${num(t.refundedOrders)}`}
                    tone={t.lossOrders ? 'warn' : undefined}
                    detail={`${t.lossOrders ? `≈ ${usd(-t.lossUsd)} lost · ` : ''}≈ ${usd(t.refundedUsd)} refunded`}
                />
            </dl>

            {parts.length ? (
                <div className="mt-5">
                    <div className="flex h-4 w-full gap-[2px] overflow-hidden rounded" role="img" aria-label={parts.map((x) => `${x.label} ${pct((x.value / whole) * 100)}`).join(', ')}>
                        {parts.map((x) =>
                            x.value > 0 ? <span key={x.key} title={`${x.label}: ≈ ${usd(x.value)} (${pct((x.value / whole) * 100)} of sales)`} style={{ width: `${(x.value / whole) * 100}%`, backgroundColor: x.color }} /> : null,
                        )}
                    </div>
                    <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                        {parts.map((x) => (
                            <li key={x.key} className="inline-flex items-center gap-1.5">
                                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: x.color }} aria-hidden="true" />
                                {x.label} {pct((x.value / whole) * 100)}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            <div className="mt-5 grid gap-6 xl:grid-cols-2">
                <div className="-mx-5 overflow-x-auto xl:mx-0">
                    <table className="w-full min-w-[640px] text-sm">
                        <caption className="px-5 pb-2 text-left text-sm font-semibold text-slate-800 xl:px-0 dark:text-slate-200">By store</caption>
                        <thead className={tableHead}>
                            <tr>
                                <th scope="col" className="px-5 py-2 font-medium xl:pl-3">Store</th>
                                <th scope="col" className={th}>Orders</th>
                                <th scope="col" className={th}>Sales</th>
                                <th scope="col" className={th}>Fees</th>
                                <th scope="col" className={th}>Ship · cost</th>
                                <th scope="col" className={th}>Profit</th>
                                <th scope="col" className={th}>Margin</th>
                                <th scope="col" className="px-5 py-2 text-right font-medium xl:pr-3">Per order</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {p.accounts.map((a) => (
                                <tr key={a.key}>
                                    <td className="px-5 py-2 xl:pl-3">
                                        <div className="font-medium text-slate-800 dark:text-slate-200">{accountLabel(a.key)}</div>
                                        {a.estimatedOrders ? <div className="text-xs text-slate-500">{num(a.estimatedOrders)} of {num(a.orders)} orders estimated</div> : null}
                                    </td>
                                    <td className={td}>{num(a.orders)}</td>
                                    <td className={td}>≈ {usd(a.salesUsd)}</td>
                                    <td className={td}>
                                        ≈ {usd(a.feesUsd + a.estFeesUsd)}
                                        {a.feeRate !== null ? <div className="text-xs text-slate-500">{pct(a.feeRate)}</div> : null}
                                    </td>
                                    <td className={td}>{a.otherCostsUsd !== null ? `≈ ${usd(a.otherCostsUsd)}` : '—'}</td>
                                    <td className={`${td} font-medium`}>≈ {usd(a.profitUsd)}</td>
                                    <td className={td}>{pct(a.margin)}</td>
                                    <td className="px-5 py-2 text-right tabular-nums xl:pr-3">{a.profitPerOrderUsd !== null ? usd(a.profitPerOrderUsd) : '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="-mx-5 overflow-x-auto xl:mx-0">
                    <table className="w-full min-w-[520px] text-sm">
                        <caption className="px-5 pb-2 text-left text-sm font-semibold text-slate-800 xl:px-0 dark:text-slate-200">By brand (top 15 by sales)</caption>
                        <thead className={tableHead}>
                            <tr>
                                <th scope="col" className="px-5 py-2 font-medium xl:pl-3">Brand</th>
                                <th scope="col" className={th}>Sold</th>
                                <th scope="col" className={th}>Sales</th>
                                <th scope="col" className={th}>Profit</th>
                                <th scope="col" className={th}>Margin</th>
                                <th scope="col" className="px-5 py-2 text-right font-medium xl:pr-3">Per item</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {p.brands.map((b) => (
                                <tr key={b.name}>
                                    <td className="max-w-[12rem] truncate px-5 py-2 font-medium text-slate-800 xl:pl-3 dark:text-slate-200" title={b.name}>
                                        {b.name}
                                        {b.lossOrders ? <span className="ml-1 text-xs font-normal text-amber-700 dark:text-amber-400">{b.lossOrders} at a loss</span> : null}
                                    </td>
                                    <td className={td}>{num(b.units)}</td>
                                    <td className={td}>≈ {usd(b.salesUsd)}</td>
                                    <td className={td}>{b.profitUsd !== null ? `≈ ${usd(b.profitUsd)}` : '—'}</td>
                                    <td className={td}>{pct(b.margin)}</td>
                                    <td className="px-5 py-2 text-right tabular-nums xl:pr-3">{b.profitPerItemUsd !== null ? usd(b.profitPerItemUsd) : '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
            <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
                Profit is the figure recorded at sale: after eBay fees and shipping, and after item cost only where a cost was entered (most Artistic Haul US orders), so stores without item costs show a higher margin.
                Orders that arrived live without a fee or profit figure ({num(t.estimatedOrders)} here) are estimated from the same store's own fee rate and margin. Refunded and cancelled orders are left out.
            </p>
        </Section>
    );
}

/* ── Unique SKUs ── */

function SkuSection({ data, periodLabel, accountLabel }: { data: Insights; periodLabel: string; accountLabel: (key: string) => string }) {
    const s = data.skus;
    const totalSharedSold = s.stores.reduce((x, r) => x + r.soldShared, 0);
    const scoped = data.account !== 'all';
    const period = periodLabel === 'all time' ? 'all time' : `last ${periodLabel}`;
    return (
        <Section
            title="Unique SKUs"
            description={`The same item is often listed on several stores. Here every SKU counts once, so stock, value and sell-through describe real items${scoped ? ' (SKUs this store lists or sold, across every store)' : ''}. Listings at quantity 0 are left out.`}
        >
            <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
                <MiniStat label="Unique SKUs in stock" value={num(s.activeSkus)} detail={`${num(s.activeListings)} listings · ${s.listingsPerSku ?? '—'} per SKU`} />
                <MiniStat label="Stock value, one per SKU" value={`≈ ${usd(s.uniqueValueUsd, true)}`} detail={`vs ≈ ${usd(s.listedValueUsd, true)} counting every listing`} />
                <MiniStat label={`SKUs sold · ${period}`} value={num(s.soldSkus)} detail={`${num(s.soldUnits)} units · ≈ ${usd(s.soldSalesUsd, true)}`} />
                <MiniStat label="Sell-through by SKU" value={pct(s.sellThrough)} detail="SKUs sold ÷ (sold + in stock)" />
                <MiniStat label="Priced differently" value={num(s.priceDiffers)} detail="SKUs on 2+ stores, prices > 5% apart" />
                <MiniStat
                    label="Sold, still listed"
                    value={num(s.soldStillListed)}
                    tone={s.soldStillListed ? 'warn' : undefined}
                    detail={s.soldStillListed ? 'check stock: listed after a sale' : 'no sold SKU is still listed'}
                />
            </dl>

            <div className="mt-5 grid gap-6 lg:grid-cols-3">
                <div>
                    <h3 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-200">Stores each SKU is listed on</h3>
                    <BarList
                        ariaLabel="Unique SKUs by number of stores"
                        labelWidth="6rem"
                        rows={[
                            { key: '1', label: '1 store', value: s.byStoreCount.one, valueLabel: num(s.byStoreCount.one) },
                            { key: '2', label: '2 stores', value: s.byStoreCount.two, valueLabel: num(s.byStoreCount.two) },
                            { key: '3', label: '3+ stores', value: s.byStoreCount.threePlus, valueLabel: num(s.byStoreCount.threePlus) },
                        ]}
                    />
                    {s.outOfStockListings ? <p className="mt-3 text-xs text-slate-500">{num(s.outOfStockListings)} active listings at quantity 0 not counted.</p> : null}
                </div>
                <div className="-mx-5 overflow-x-auto lg:col-span-2 lg:mx-0">
                    <table className="w-full min-w-[600px] text-sm">
                        <caption className="px-5 pb-2 text-left text-sm font-semibold text-slate-800 lg:px-0 dark:text-slate-200">By store</caption>
                        <thead className={tableHead}>
                            <tr>
                                <th scope="col" className="px-5 py-2 font-medium lg:pl-3">Store</th>
                                <th scope="col" className={th}>SKUs in stock</th>
                                <th scope="col" className={th}>Only here</th>
                                <th scope="col" className={th}>Also elsewhere</th>
                                <th scope="col" className={th}>SKUs sold</th>
                                <th scope="col" className="px-5 py-2 text-right font-medium lg:pr-3">Share of shared-SKU sales</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {s.stores.map((r) => (
                                <tr key={r.key}>
                                    <td className="px-5 py-2 font-medium text-slate-800 lg:pl-3 dark:text-slate-200">{accountLabel(r.key)}</td>
                                    <td className={td}>{num(r.skus)}</td>
                                    <td className={td}>{num(r.exclusive)}</td>
                                    <td className={td}>{num(r.shared)}</td>
                                    <td className={td}>{num(r.soldSkus)}</td>
                                    <td className="px-5 py-2 text-right tabular-nums lg:pr-3">{totalSharedSold ? pct((r.soldShared / totalSharedSold) * 100) : '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {s.stillListed.length ? (
                <div className="-mx-5 mt-6 overflow-x-auto">
                    <table className="w-full min-w-[760px] text-sm">
                        <caption className="px-5 pb-2 text-left text-sm font-semibold text-slate-800 dark:text-slate-200">Sold in this period but still listed (latest 25)</caption>
                        <thead className={tableHead}>
                            <tr>
                                <th scope="col" className="px-5 py-2 font-medium">SKU · item</th>
                                <th scope="col" className="px-3 py-2 font-medium">Sold on</th>
                                <th scope="col" className="px-3 py-2 font-medium">Still listed on</th>
                                <th scope="col" className="px-5 py-2 text-right font-medium">Last sold</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {s.stillListed.map((r) => (
                                <tr key={r.sku} className="align-top">
                                    <td className="max-w-[24rem] px-5 py-2">
                                        <div className="font-medium text-slate-800 dark:text-slate-200">{r.sku}</div>
                                        <div className="truncate text-xs text-slate-500" title={r.title ?? undefined}>
                                            {r.url ? (
                                                <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
                                                    {r.title ?? 'Open listing'}
                                                    <ExternalLink size={11} aria-hidden="true" />
                                                </a>
                                            ) : (
                                                r.title
                                            )}
                                        </div>
                                    </td>
                                    <td className="px-3 py-2 text-xs text-slate-600 dark:text-slate-300">{r.soldOn.map(accountLabel).join(', ')}</td>
                                    <td className="px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                                        {r.listedOn.map(accountLabel).join(', ')}
                                        {r.listings > r.listedOn.length ? ` (${r.listings} listings)` : ''}
                                    </td>
                                    <td className="whitespace-nowrap px-5 py-2 text-right text-slate-600 dark:text-slate-300">{dateFmt(r.lastSoldAt, true)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : null}
        </Section>
    );
}

/* ── Store by store ── */

function StoreDimTable({ title, noun, rows }: { title: string; noun: string; rows: StoreDim[] }) {
    return (
        <div>
            <h4 className="mb-1.5 text-sm font-semibold text-slate-800 dark:text-slate-200">{title}</h4>
            {rows.length ? (
                <table className="w-full text-sm">
                    <thead className="text-left text-xs text-slate-500">
                        <tr>
                            <th scope="col" className="py-1 pr-2 font-medium">{noun}</th>
                            <th scope="col" className="py-1 pr-2 text-right font-medium">Sold</th>
                            <th scope="col" className="py-1 pr-2 text-right font-medium">Sales</th>
                            <th scope="col" className="py-1 text-right font-medium">Listed</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {rows.map((r) => (
                            <tr key={r.name}>
                                <td className="max-w-[9rem] truncate py-1 pr-2 text-slate-800 dark:text-slate-200" title={r.name}>{r.name}</td>
                                <td className="py-1 pr-2 text-right tabular-nums">{num(r.sold)}</td>
                                <td className="py-1 pr-2 text-right tabular-nums">{r.salesUsd ? `≈ ${usd(r.salesUsd)}` : '—'}</td>
                                <td className="py-1 text-right tabular-nums">{num(r.active)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            ) : (
                <p className="text-sm text-slate-500">Nothing yet.</p>
            )}
        </div>
    );
}

function StoreCard({ a, data, periodLabel, onFocus }: { a: Account; data: Insights; periodLabel: string; onFocus: () => void }) {
    const p = data.profitability.accounts.find((x) => x.key === a.key);
    const s = data.skus.stores.find((x) => x.key === a.key);
    const v = data.storeViews[a.key];
    const h = v?.health;
    const placed = a.orders - a.cancelled;
    const healthRows: [string, number | string][] = h
        ? [
              ['No size', h.noSize],
              ['No colour', h.noColor],
              ['No brand', h.noBrand],
              ['Under 3 photos', h.fewPhotos],
              ['Tagged Low Views', h.lowViews],
              ['With watchers', h.watched],
              ['Listed in the last 7 days', h.new7d],
              ['Median days since listed', h.medianAgeDays ?? '—'],
          ]
        : [];
    return (
        <article className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900" aria-label={`${a.storeName ?? a.sellerId} · ${a.marketplaceLabel}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        {a.storeName ?? a.sellerId} <span className="font-normal text-slate-500">· {a.marketplaceLabel}</span>
                    </h3>
                    <p className="text-xs text-slate-500">{a.sellerId}</p>
                </div>
                <div className="flex items-center gap-2">
                    <SyncBadge account={a} />
                    {data.account === 'all' ? (
                        <button type="button" onClick={onFocus} className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
                            Show only this store
                        </button>
                    ) : null}
                </div>
            </div>

            <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <MiniStat label="Active listings" value={num(a.activeListings)} detail={h ? `${num(h.inStock)} in stock · ${num(h.outOfStock)} at quantity 0` : undefined} />
                <MiniStat label="Unique SKUs in stock" value={s ? num(s.skus) : '—'} detail={s ? `${num(s.exclusive)} only on this store · ${num(s.shared)} also elsewhere` : undefined} />
                <MiniStat
                    label="Listed value"
                    value={`≈ ${usd(a.activeValueUsd, true)}`}
                    detail={`${a.currency && a.currency !== 'USD' ? `${money(a.activeValue, a.currency)} · ` : ''}avg ${h?.avgPriceUsd != null ? usd(h.avgPriceUsd) : '—'}`}
                />
                <MiniStat label={`Sold · ${periodLabel}`} value={num(a.soldUnits)} detail={`${pct(a.sellThrough)} sell-through`} />
                <MiniStat label="Orders · sales" value={`${num(placed)} · ≈ ${usd(a.salesUsd, true)}`} detail={a.avgOrderUsd !== null ? `avg order ${usd(a.avgOrderUsd)}` : undefined} />
                <MiniStat
                    label="eBay fees"
                    value={p ? `≈ ${usd(p.feesUsd + p.estFeesUsd, true)}` : '—'}
                    detail={p && p.feeRate !== null ? `${pct(p.feeRate)} of sales${p.estFeesUsd ? ' · part estimated' : ''}` : undefined}
                />
                <MiniStat
                    label="Profit"
                    value={p ? `≈ ${usd(p.profitUsd, true)}` : '—'}
                    detail={p ? `${pct(p.margin)} margin${p.estimatedOrders ? ` · ${num(p.estimatedOrders)} of ${num(p.orders)} orders estimated` : ''}` : undefined}
                />
                <MiniStat
                    label="To ship · returns"
                    value={`${num(a.awaitingShipment)} · ${num(a.returns)}`}
                    tone={a.awaitingShipment ? 'warn' : undefined}
                    detail={`${num(a.cancelled)} cancelled · ≈ ${usd(a.refundsUsd)} refunded`}
                />
            </dl>

            <div className="mt-5 grid gap-6 lg:grid-cols-3">
                <StoreDimTable title="Top brands" noun="Brand" rows={v?.brands ?? []} />
                <StoreDimTable title="Top item types" noun="Type" rows={v?.types ?? []} />
                <div>
                    <h4 className="mb-1.5 text-sm font-semibold text-slate-800 dark:text-slate-200">Listing health</h4>
                    <dl className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
                        {healthRows.map(([label, value]) => (
                            <div key={label} className="flex justify-between gap-2 py-1">
                                <dt className="text-slate-600 dark:text-slate-300">{label}</dt>
                                <dd className="tabular-nums text-slate-900 dark:text-slate-100">{typeof value === 'number' ? num(value) : value}</dd>
                            </div>
                        ))}
                    </dl>
                    {v?.locations.length ? (
                        <p className="mt-2 text-xs text-slate-500">Ships from: {v.locations.map((l) => `${COUNTRY[l.country] ?? l.country} ${num(l.active)}`).join(' · ')}</p>
                    ) : null}
                </div>
            </div>

            {v?.recent.length ? (
                <div className="mt-5">
                    <h4 className="mb-1.5 text-sm font-semibold text-slate-800 dark:text-slate-200">Latest sales</h4>
                    <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
                        {v.recent.map((r) => (
                            <li key={`${r.orderId}-${r.itemId}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5">
                                <span className="min-w-0 flex-1 truncate text-slate-800 dark:text-slate-200" title={r.title ?? undefined}>
                                    {r.url ? (
                                        <a href={r.url} target="_blank" rel="noreferrer" className="hover:underline">
                                            {r.title ?? r.itemId}
                                        </a>
                                    ) : (
                                        (r.title ?? r.itemId)
                                    )}
                                    {r.sku ? <span className="ml-1.5 text-xs text-slate-500">{r.sku}</span> : null}
                                </span>
                                <span className="whitespace-nowrap text-xs text-slate-500">
                                    {dateFmt(r.orderedAt, true)} · {r.statusLabel}
                                </span>
                                <span className="w-28 whitespace-nowrap text-right tabular-nums">
                                    {money(r.amount, r.currency)}
                                    {r.profit !== null ? <span className="ml-1 text-xs text-slate-500">({money(r.profit, r.currency)})</span> : null}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </article>
    );
}

function StoreBreakdown({ data, periodLabel, accountLabel, onFocus }: { data: Insights; periodLabel: string; accountLabel: (key: string) => string; onFocus: (key: string) => void }) {
    const visible = data.accounts.filter((a) => (data.account === 'all' || a.key === data.account) && a.activeListings + a.endedListings > 0);
    const orderOnly = data.accounts.filter((a) => (data.account === 'all' || a.key === data.account) && a.activeListings + a.endedListings === 0 && a.orders > 0);
    return (
        <section aria-labelledby="store-by-store" className="space-y-4">
            <div>
                <h2 id="store-by-store" className="text-lg font-semibold text-slate-900 dark:text-slate-100">Store by store</h2>
                <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                    Each store's own listings and numbers for the {periodLabel === 'all time' ? 'whole record' : `last ${periodLabel}`}. Profit, fees and SKU figures use the same rules as the sections above.
                </p>
            </div>
            {visible.map((a) => (
                <StoreCard key={a.key} a={a} data={data} periodLabel={periodLabel} onFocus={() => onFocus(a.key)} />
            ))}
            {orderOnly.length ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                    Orders placed through other eBay sites, with no listings of their own:{' '}
                    {orderOnly.map((a) => `${accountLabel(a.key)} ${num(a.orders - a.cancelled)} order${a.orders - a.cancelled === 1 ? '' : 's'} ≈ ${usd(a.salesUsd)}`).join(' · ')}.
                </p>
            ) : null}
        </section>
    );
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
                    {busy ? 'Loading…' : 'Load export files'}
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
    const pt = data?.profitability.totals;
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
                subtitle="Sales, profit, stock and listing health for every Fashion eBay store. Orders come in live from Omni's eBay order poll and listing changes are pulled from eBay every hour."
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
                <Section title="Load the baseline" description="No Fashion sales data yet. Load the export files once; the connected stores keep it current from then on.">
                    {canManage ? <BaselineUpload onDone={load} /> : <p className="text-sm text-slate-500">Ask a Fashion administrator (Fashion import permission) to load the export files.</p>}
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
                            label="Profit"
                            value={pt && pt.profitUsd !== null ? `≈ ${usd(pt.profitUsd, true)}` : '—'}
                            detail={pt && pt.margin !== null ? `${pct(pt.margin)} margin · ${usd(pt.profitPerOrderUsd ?? 0)} per order` : 'No profit figures in this period'}
                        />
                        <StatTile
                            label="eBay fees"
                            value={pt && pt.allFeesUsd ? `≈ ${usd(pt.allFeesUsd, true)}` : '—'}
                            detail={pt && pt.feeRate !== null ? `${pct(pt.feeRate)} of sales${pt.estFeesUsd ? ` · ≈ ${usd(pt.estFeesUsd)} estimated` : ''}` : 'No fee data in this period'}
                        />
                        <StatTile
                            label="Active listings"
                            value={num(t.activeListings)}
                            detail={`${num(data.skus.activeSkus)} unique SKUs · ≈ ${usd(t.activeValueUsd, true)} listed`}
                        />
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

                    <ProfitabilitySection data={data} periodLabel={periodLabel} accountLabel={accountLabel} />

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

                    <SkuSection data={data} periodLabel={periodLabel} accountLabel={accountLabel} />

                    {/* What sells */}
                    <Section
                        title="What sells"
                        description={`Items sold in the ${periodLabel === 'all time' ? 'whole record' : `last ${periodLabel}`} (orders, plus listings marked sold) against what is still listed. Sell-through = sold ÷ (sold + still listed).`}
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

                    <Section title="Listing health" description="Active listings missing what Fashion buyers filter on, or tagged Low Views or stale.">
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

                    <StoreBreakdown
                        data={data}
                        periodLabel={periodLabel}
                        accountLabel={accountLabel}
                        onFocus={(key) => {
                            setAccount(key);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                    />

                    <Section
                        title="Data and sync"
                        description="Where these figures come from: the connected eBay stores, synced every hour, and Omni's order poll."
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
                                <dt className="text-slate-500">Listings imported · updated live from eBay</dt>
                                <dd className="mt-1 font-semibold tabular-nums">
                                    {num(data.data.listings['3dsellers'] ?? 0)} · {num(data.data.listings.ebay ?? 0)}
                                </dd>
                            </div>
                            <div>
                                <dt className="text-slate-500">Order lines imported · live · both</dt>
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
                    </Section>
                </>
            ) : null}
        </div>
    );
}
