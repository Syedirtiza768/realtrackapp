import type { ReactNode } from 'react';
import { CheckCircle2, CircleAlert, OctagonAlert } from 'lucide-react';
import { PIM_STATUS_LABEL, type PimEbayStatus, type PimRule } from '../../lib/pimApi';

const whole = new Intl.NumberFormat('en-US');
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const priceFormats = new Map<string, Intl.NumberFormat>();
/** Formatter for a currency; an unknown or missing code shows as US dollars, as before. */
const priceFormat = (currency: string | null | undefined) => {
  const code = /^[A-Z]{3}$/i.test(currency ?? '') ? currency!.toUpperCase() : 'USD';
  let format = priceFormats.get(code);
  if (!format) {
    format = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
    priceFormats.set(code, format);
  }
  return format;
};

export const fmtInt = (n: number | null | undefined) => (n === null || n === undefined ? '-' : whole.format(n));
export const fmtMoney = (n: number | null | undefined) => (n === null || n === undefined ? '-' : money.format(n));
export const fmtPrice = (n: number | null | undefined, currency?: string | null) =>
  n === null || n === undefined ? '-' : priceFormat(currency).format(n);
export const fmtPct = (part: number, total: number) =>
  total > 0 ? `${((part / total) * 100).toFixed(part / total < 0.1 ? 1 : 0)}%` : '-';

/** A calendar day (YYYY-MM-DD) as "14 Dec 2026", whatever the viewer's time zone. */
export const fmtDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function fmtDateTime(value: string | null | undefined) {
  if (!value) return '-';
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const STATUS_STYLE: Record<PimEbayStatus, string> = {
  ready: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
  optimize: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300',
  blocked: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300',
};
const STATUS_ICON = { ready: CheckCircle2, optimize: CircleAlert, blocked: OctagonAlert };

/** Status always carries its words; color is never the only signal. */
export function StatusBadge({ status, short = false }: { status: PimEbayStatus | null; short?: boolean }) {
  if (!status) return <span className="text-xs text-slate-400">Not analysed</span>;
  const Icon = STATUS_ICON[status];
  const label = short ? { ready: 'Ready', optimize: 'Optimize', blocked: 'Blocked' }[status] : PIM_STATUS_LABEL[status];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[status]}`}>
      <Icon size={12} aria-hidden="true" />
      {label}
    </span>
  );
}

export function ScorePill({ score }: { score: number | null }) {
  if (score === null || score === undefined) return <span className="text-slate-400">-</span>;
  const tone =
    score >= 90
      ? 'text-emerald-700 dark:text-emerald-400'
      : score >= 75
        ? 'text-slate-700 dark:text-slate-200'
        : score >= 50
          ? 'text-amber-700 dark:text-amber-400'
          : 'text-red-700 dark:text-red-400';
  return <span className={`font-semibold tabular-nums ${tone}`}>{score}</span>;
}

export function ImpactBadge({ rule }: { rule: Pick<PimRule, 'ebay' | 'severity'> }) {
  if (rule.ebay === 'blocker')
    return <span className="whitespace-nowrap rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">Blocks listing</span>;
  if (rule.ebay === 'optimize')
    return <span className="whitespace-nowrap rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{rule.severity === 'info' ? 'Minor' : 'Optimization'}</span>;
  return <span className="whitespace-nowrap rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">Data check</span>;
}

export function Card({ title, action, children, className = '' }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 ${className}`}>
      {title ? (
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** Renders what a rule recorded for one product, e.g. `price $9.00 · median $180.00`. */
export function IssueDetail({ detail }: { detail: Record<string, unknown> | null | undefined }) {
  if (!detail) return null;
  const parts = Object.entries(detail)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([key, value]) => {
      const label = key.replace(/([A-Z])/g, ' $1').toLowerCase();
      const text = Array.isArray(value)
        ? value.join(', ')
        : typeof value === 'number' && /price|median|low|high/i.test(key)
          ? fmtPrice(value)
          : String(value);
      return `${label}: ${text}`;
    });
  if (parts.length === 0) return null;
  return <span className="text-slate-600 dark:text-slate-300">{parts.join(' · ')}</span>;
}

export const buttonClass =
  'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
export const primaryButtonClass =
  'inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white';
export const inputClass =
  'min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';
