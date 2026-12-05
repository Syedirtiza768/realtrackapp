import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Clock, RefreshCw } from 'lucide-react';
import { fetchWithAuth } from '../../lib/authApi';
import WorkspacePageHeader from '../layout/WorkspacePageHeader';
import { Badge } from '../ui/badge';
import { EmptyState, ErrorState, LoadingPlaceholder } from '../ui/StatusBlock';

/* ── API shape (backend: dashboard/all-verticals-overview.service.ts) ── */

type Money = Record<string, number>;

type StoreView = {
    storeId: string;
    storeName: string;
    channel: string;
    storeStatus: string;
    vertical: string;
    verticalLabel: string;
    connection: 'connected' | 'reconnect_required' | 'disabled' | 'not_connected';
    accountName: string | null;
    activeListings: number;
    marketplaces: { site: string; label: string; listings: number }[];
    listedValue: Money;
    listedValueUsd: number;
    lastListingSyncAt: string | null;
    listingsStale: boolean;
    orders: number;
    previousOrders: number;
    units: number;
    revenue: Money;
    revenueUsd: number;
    previousRevenueUsd: number;
    avgOrderValueUsd: number | null;
    statusCounts: Record<string, number>;
    awaitingShipment: number;
    lastOrderAt: string | null;
    needsAttention: boolean;
};

type Overview = {
    generatedAt: string;
    vertical: string | null;
    verticalLabel: string;
    period: { days: number; from: string; to: string; previousFrom: string };
    listingsSnapshot: { computedAt: string | null; refreshing: boolean };
    fx: { perUsd: Record<string, number>; fromEnv: string[]; missing: string[] };
    totals: {
        stores: number;
        storesNeedingAttention: number;
        activeListings: number;
        listedValue: Money;
        listedValueUsd: number;
        orders: number;
        previousOrders: number;
        units: number;
        revenue: Money;
        revenueUsd: number;
        previousRevenueUsd: number;
        awaitingShipment: number;
        ordersWithoutStore: number;
    };
    verticals: {
        vertical: string;
        label: string;
        stores: number;
        storesNeedingAttention: number;
        activeListings: number;
        listedValue: Money;
        listedValueUsd: number;
        orders: number;
        previousOrders: number;
        revenue: Money;
        revenueUsd: number;
        previousRevenueUsd: number;
        awaitingShipment: number;
    }[];
    orderStatuses: { status: string; label: string; count: number; revenueUsd: number; open: boolean }[];
    marketplaces: { site: string; label: string; activeListings: number; listedValue: Money; listedValueUsd: number; stores: number }[];
    stores: StoreView[];
    stock: {
        available: boolean;
        itemsOnHand: number;
        unitsOnHand: number;
        valueAtCost: number | null;
        uncostedItems: number;
        canSeeCost: boolean;
    };
};

const PERIODS = [7, 30, 90, 365] as const;

export type OverviewVertical = 'automotive' | 'fashion' | 'business_industrial';

const VERTICAL_COPY: Record<OverviewVertical, { eyebrow: string; subtitle: string }> = {
    automotive: {
        eyebrow: 'Automotive',
        subtitle: 'How every Automotive store is performing: active listings per eBay marketplace, inventory value, orders and where each order stands on eBay.',
    },
    fashion: {
        eyebrow: 'Fashion',
        subtitle: 'How every Fashion store is performing: active listings per eBay marketplace, inventory value, orders and where each order stands on eBay.',
    },
    business_industrial: {
        eyebrow: 'Business & Industrial',
        subtitle: 'How every Business & Industrial store is performing: active listings per eBay marketplace, inventory value, orders and where each order stands on eBay.',
    },
};

/* ── Formatting ── */

const intFmt = new Intl.NumberFormat('en-US');
const compactFmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function n(value: number): string {
    return intFmt.format(value);
}

function usd(value: number, compact = false): string {
    if (compact && Math.abs(value) >= 10_000) return `$${compactFmt.format(value)}`;
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
}

function money(value: number, currency: string): string {
    try {
        return new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency,
            maximumFractionDigits: 0,
            notation: Math.abs(value) >= 100_000 ? 'compact' : 'standard',
        }).format(value);
    } catch {
        return `${n(Math.round(value))} ${currency}`;
    }
}

function moneyList(m: Money): string {
    const parts = Object.entries(m)
        .filter(([, v]) => v)
        .sort((a, b) => b[1] - a[1])
        .map(([cur, v]) => money(v, cur));
    return parts.length ? parts.join(' · ') : '—';
}

function ago(iso: string | null): string {
    if (!iso) return 'never';
    const ms = Date.now() - new Date(iso).getTime();
    const minutes = Math.round(ms / 60_000);
    if (minutes < 60) return `${Math.max(minutes, 0)} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} h ago`;
    return `${Math.round(hours / 24)} days ago`;
}

function change(current: number, previous: number): { pct: number | null; up: boolean } {
    if (!previous) return { pct: current ? null : 0, up: current >= 0 };
    const pct = ((current - previous) / previous) * 100;
    return { pct, up: pct >= 0 };
}

/* ── Small pieces ── */

function Trend({ current, previous, days }: { current: number; previous: number; days: number }) {
    const { pct, up } = change(current, previous);
    if (pct === 0 && !current) return <span className="text-xs text-slate-400">no change</span>;
    const label = pct === null ? 'new' : `${up ? '+' : ''}${Math.round(pct)}%`;
    const Icon = up ? ArrowUpRight : ArrowDownRight;
    return (
        <span
            className={`inline-flex items-center gap-0.5 text-xs font-medium ${up ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}
            title={`Previous ${days} days: ${n(Math.round(previous))}`}
        >
            <Icon size={14} aria-hidden="true" />
            {label}
            <span className="sr-only"> compared with the previous {days} days</span>
        </span>
    );
}

function StatTile({ label, value, detail, children }: { label: string; value: string; detail?: string; children?: React.ReactNode }) {
    return (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">{value}</p>
            {detail ? <p className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400" title={detail}>{detail}</p> : null}
            {children ? <div className="mt-1">{children}</div> : null}
        </div>
    );
}

/** Horizontal magnitude bars: one hue, sorted, value labels on every row, hover title. */
function BarList({ rows, ariaLabel }: { rows: { key: string; label: string; value: number; valueLabel: string; hint?: string; muted?: boolean }[]; ariaLabel: string }) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return (
        <ul className="space-y-2" aria-label={ariaLabel}>
            {rows.map((r) => (
                <li
                    key={r.key}
                    className="grid items-center gap-3 text-sm"
                    style={{ gridTemplateColumns: 'minmax(7rem, 11rem) minmax(0, 1fr) 4.5rem' }}
                    title={r.hint ?? `${r.label}: ${r.valueLabel}`}
                >
                    <span className="truncate text-slate-700 dark:text-slate-300">{r.label}</span>
                    <span className="h-3 rounded-sm bg-slate-100 dark:bg-slate-800" aria-hidden="true">
                        <span
                            className="block h-3 rounded-r"
                            style={{
                                width: `${Math.max(1.5, (r.value / max) * 100)}%`,
                                backgroundColor: r.muted ? 'var(--overview-bar-muted, #94a3b8)' : 'var(--brand-primary)',
                            }}
                        />
                    </span>
                    <span className="text-right tabular-nums text-slate-900 dark:text-slate-100">{r.valueLabel}</span>
                </li>
            ))}
        </ul>
    );
}

const CONNECTION_BADGE: Record<StoreView['connection'], { label: string; variant: 'success' | 'warning' | 'destructive' | 'secondary' }> = {
    connected: { label: 'Connected', variant: 'success' },
    reconnect_required: { label: 'Reconnect needed', variant: 'warning' },
    disabled: { label: 'Disabled', variant: 'destructive' },
    not_connected: { label: 'No eBay account', variant: 'secondary' },
};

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

/* ── Page ── */

export default function StoreOverviewPage({ vertical }: { vertical: OverviewVertical }) {
    const [days, setDays] = useState<number>(30);
    const [data, setData] = useState<Overview | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);

    const load = useCallback(() => {
        setLoading(true);
        setError('');
        fetchWithAuth<Overview>(`/api/dashboard/store-overview?vertical=${vertical}&days=${days}`)
            .then((result) => setData(result))
            .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load the overview'))
            .finally(() => setLoading(false));
    }, [days, vertical]);

    useEffect(() => {
        load();
    }, [load]);

    // While the listing snapshot is being computed, check back once it should be ready.
    useEffect(() => {
        if (!data?.listingsSnapshot.refreshing) return;
        const timer = window.setTimeout(load, 45_000);
        return () => window.clearTimeout(timer);
    }, [data, load]);

    const stores = data?.stores ?? [];
    const totals = data?.totals ?? null;
    const marketplaceRows = data?.marketplaces ?? [];
    const statusRows = data?.orderStatuses ?? [];
    const untracked = statusRows.find((s) => s.status === 'not_tracked')?.count ?? 0;

    return (
        <div className="space-y-6">
            <WorkspacePageHeader
                eyebrow={VERTICAL_COPY[vertical].eyebrow}
                title="Store performance"
                subtitle={VERTICAL_COPY[vertical].subtitle}
            >
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900" role="group" aria-label="Period">
                    {PERIODS.map((d) => (
                        <button
                            key={d}
                            type="button"
                            onClick={() => setDays(d)}
                            aria-pressed={days === d}
                            className={`min-h-9 rounded-md px-3 text-sm font-medium ${days === d ? 'text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'}`}
                            style={days === d ? { backgroundColor: 'var(--brand-primary)', color: 'var(--brand-primary-fg)' } : undefined}
                        >
                            {d === 365 ? '12 months' : `${d} days`}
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
            </WorkspacePageHeader>

            {error ? <ErrorState message={error} onRetry={load} /> : null}
            {loading && !data ? <LoadingPlaceholder label="Loading store performance" rows={5} /> : null}

            {data && totals ? (
                <>
                    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1">
                            <Clock size={13} aria-hidden="true" />
                            Listings as of {data.listingsSnapshot.computedAt ? ago(data.listingsSnapshot.computedAt) : '—'}
                            {data.listingsSnapshot.refreshing ? ' (updating…)' : ''}
                        </span>
                        <span>Orders live · last {data.period.days} days vs the {data.period.days} days before</span>
                        <span title={Object.entries(data.fx.perUsd).map(([c, r]) => `1 USD = ${r} ${c}`).join(', ')}>
                            USD totals are approximate (reference exchange rates{data.fx.fromEnv.length ? `; ${data.fx.fromEnv.join(', ')} from settings` : ''})
                            {data.fx.missing.length ? `; excludes ${data.fx.missing.join(', ')}` : ''}
                        </span>
                    </p>

                    {!data.listingsSnapshot.computedAt ? (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                            Listing figures are being computed for the first time (about a minute). Orders below are already live.
                        </div>
                    ) : null}

                    {/* Headline numbers */}
                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
                        <StatTile
                            label="Stores"
                            value={n(totals.stores)}
                            detail={totals.storesNeedingAttention ? `${totals.storesNeedingAttention} need attention` : 'All healthy'}
                        />
                        <StatTile label="Active listings" value={n(totals.activeListings)} detail={`${marketplaceRows.length} marketplace${marketplaceRows.length === 1 ? '' : 's'}`} />
                        <StatTile label="Listed inventory value" value={`≈ ${usd(totals.listedValueUsd, true)}`} detail={moneyList(totals.listedValue)} />
                        <StatTile label={`Orders · ${data.period.days === 365 ? '12 months' : `${data.period.days} days`}`} value={n(totals.orders)} detail={`${n(totals.units)} units · ≈ ${usd(totals.revenueUsd, true)}`}>
                            <Trend current={totals.orders} previous={totals.previousOrders} days={data.period.days} />
                        </StatTile>
                        <StatTile label="Awaiting shipment" value={n(totals.awaitingShipment)} detail="Open on eBay, any age" />
                    </div>

                    <div className="grid gap-4 lg:grid-cols-2">
                        <Section
                            title="Order status on eBay"
                            description={`Orders placed in the last ${data.period.days === 365 ? '12 months' : `${data.period.days} days`}, by their current eBay state.`}
                        >
                            {statusRows.length ? (
                                <>
                                    <BarList
                                        ariaLabel="Orders by status"
                                        rows={statusRows.map((s) => ({
                                            key: s.status,
                                            label: s.label,
                                            value: s.count,
                                            valueLabel: n(s.count),
                                            muted: s.status === 'not_tracked',
                                            hint: `${s.label}: ${n(s.count)} order${s.count === 1 ? '' : 's'}${s.revenueUsd ? `, ≈ ${usd(s.revenueUsd)}` : ''}`,
                                        }))}
                                    />
                                    {untracked ? (
                                        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                                            “Not tracked yet” are orders imported before eBay status was recorded; they fill in as eBay reports changes or after a status refresh.
                                        </p>
                                    ) : null}
                                </>
                            ) : (
                                <EmptyState title="No orders in this period" />
                            )}
                        </Section>

                        <Section title="Active listings by marketplace" description="Where listings are live, by eBay site (from the listing’s site and currency).">
                            {marketplaceRows.length ? (
                                <BarList
                                    ariaLabel="Active listings by marketplace"
                                    rows={marketplaceRows.map((m) => ({
                                        key: m.site,
                                        label: m.label,
                                        value: m.activeListings,
                                        valueLabel: n(m.activeListings),
                                        hint: `${m.label}: ${n(m.activeListings)} listings on ${m.stores} store${m.stores === 1 ? '' : 's'} · ${moneyList(m.listedValue)}`,
                                    }))}
                                />
                            ) : (
                                <EmptyState title="No active listings" description={data.listingsSnapshot.computedAt ? undefined : 'Listing figures are still being computed.'} />
                            )}
                        </Section>
                    </div>

                    {/* Store table */}
                    <Section
                        title={`${VERTICAL_COPY[vertical].eyebrow} stores`}
                        description="Sorted by revenue in the period. Listing counts come from the listing mirror; a store not synced for 8 days is marked stale."
                    >
                        {stores.length ? (
                            <div className="-mx-5 overflow-x-auto">
                                <table className="w-full min-w-[1180px] text-sm">
                                    <thead className="border-y border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
                                        <tr>
                                            <th scope="col" className="px-5 py-2 font-medium">Store</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Connection</th>
                                            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Active listings</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Marketplaces</th>
                                            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Listed value</th>
                                            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Orders</th>
                                            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Revenue</th>
                                            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Avg order</th>
                                            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">To ship</th>
                                            <th scope="col" className="whitespace-nowrap px-5 py-2 font-medium">Last order</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                        {stores.map((s) => {
                                            const badge = CONNECTION_BADGE[s.connection];
                                            return (
                                                <tr key={s.storeId} className="align-top hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                                                    <td className="px-5 py-3">
                                                        <div className="font-medium text-slate-900 dark:text-slate-100">{s.storeName}</div>
                                                        <div className="text-xs text-slate-500">
                                                            {s.verticalLabel} · {s.channel === 'ebay' ? 'eBay' : s.channel === 'partsbazar360' ? 'PartsBazar360' : s.channel}
                                                            {s.storeStatus !== 'active' ? ` · ${s.storeStatus}` : ''}
                                                        </div>
                                                    </td>
                                                    <td className="whitespace-nowrap px-3 py-3">
                                                        <Badge variant={badge.variant}>{badge.label}</Badge>
                                                    </td>
                                                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                                                        <div>{n(s.activeListings)}</div>
                                                        <div className={`inline-flex items-center gap-1 text-xs ${s.listingsStale ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500'}`}>
                                                            {s.listingsStale ? <AlertTriangle size={12} aria-hidden="true" /> : null}
                                                            {s.listingsStale ? 'stale · ' : ''}synced {ago(s.lastListingSyncAt)}
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-3 text-xs text-slate-600 dark:text-slate-300">
                                                        {s.marketplaces.length
                                                            ? s.marketplaces.slice(0, 4).map((m) => (
                                                                  <div key={m.site} className="whitespace-nowrap">
                                                                      {m.label} <span className="tabular-nums text-slate-500">{n(m.listings)}</span>
                                                                  </div>
                                                              ))
                                                            : '—'}
                                                        {s.marketplaces.length > 4 ? <div className="text-slate-400">+{s.marketplaces.length - 4} more</div> : null}
                                                    </td>
                                                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                                                        <div>{s.listedValueUsd ? `≈ ${usd(s.listedValueUsd, true)}` : '—'}</div>
                                                        <div className="text-xs text-slate-500">{Object.keys(s.listedValue).length > 1 ? moneyList(s.listedValue) : ''}</div>
                                                    </td>
                                                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                                                        <div>{n(s.orders)}</div>
                                                        <Trend current={s.orders} previous={s.previousOrders} days={data.period.days} />
                                                    </td>
                                                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                                                        <div>{s.revenueUsd ? `≈ ${usd(s.revenueUsd)}` : '—'}</div>
                                                        <div className="text-xs text-slate-500">{n(s.units)} units</div>
                                                    </td>
                                                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{s.avgOrderValueUsd !== null ? usd(s.avgOrderValueUsd) : '—'}</td>
                                                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{s.awaitingShipment ? <span className="font-semibold text-amber-700 dark:text-amber-400">{n(s.awaitingShipment)}</span> : '0'}</td>
                                                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{s.lastOrderAt ? ago(s.lastOrderAt) : 'none'}</td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <EmptyState title={`No ${VERTICAL_COPY[vertical].eyebrow} stores are connected yet`} />
                        )}
                    </Section>

                    <Section title="Warehouse stock" description={`${VERTICAL_COPY[vertical].eyebrow} stock recorded in the Stock module, across all warehouses.`}>
                        {data.stock.available ? (
                            <dl className="grid gap-4 sm:grid-cols-3">
                                <div>
                                    <dt className="text-sm text-slate-500">Items on hand</dt>
                                    <dd className="mt-1 text-xl font-semibold tabular-nums">{n(data.stock.itemsOnHand)}</dd>
                                </div>
                                <div>
                                    <dt className="text-sm text-slate-500">Units on hand</dt>
                                    <dd className="mt-1 text-xl font-semibold tabular-nums">{n(data.stock.unitsOnHand)}</dd>
                                </div>
                                <div>
                                    <dt className="text-sm text-slate-500">Value at unit cost</dt>
                                    <dd className="mt-1 text-xl font-semibold tabular-nums">
                                        {!data.stock.canSeeCost ? 'Hidden' : data.stock.valueAtCost !== null ? usd(data.stock.valueAtCost) : '—'}
                                    </dd>
                                    <p className="mt-1 text-xs text-slate-500">
                                        {!data.stock.canSeeCost
                                            ? 'Needs the stock valuation permission.'
                                            : data.stock.uncostedItems
                                              ? `${n(data.stock.uncostedItems)} item${data.stock.uncostedItems === 1 ? ' has' : 's have'} no unit cost and count as 0.`
                                              : 'Every item on hand has a unit cost.'}
                                    </p>
                                </div>
                            </dl>
                        ) : (
                            <p className="text-sm text-slate-500">The Stock module is not set up.</p>
                        )}
                    </Section>
                </>
            ) : null}
        </div>
    );
}
