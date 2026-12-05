/**
 * Pure helpers for the All verticals overview (see
 * docs/product/all-verticals-overview.md). No database or eBay access here.
 */

/** Money per currency code, e.g. { USD: 120.5, GBP: 40 }. */
export type MoneyByCurrency = Record<string, number>;

/**
 * eBay site of a listing, as SQL. The mirror's `marketplace_id` is the
 * account's default marketplace, not where the listing is live (one store
 * holds GBP, EUR, AUD and CAD listings under EBAY_MOTORS_US), so the site is
 * read from the listing URL's domain first and the listing currency second.
 * `host` must be the listing URL's host name, lower-cased.
 */
export const LISTING_SITE_SQL = `CASE
  WHEN host LIKE '%ebay.co.uk' THEN 'EBAY_GB'
  WHEN host LIKE '%ebay.com.au' THEN 'EBAY_AU'
  WHEN host LIKE '%ebay.de' THEN 'EBAY_DE'
  WHEN host LIKE '%ebay.fr' THEN 'EBAY_FR'
  WHEN host LIKE '%ebay.it' THEN 'EBAY_IT'
  WHEN host LIKE '%ebay.es' THEN 'EBAY_ES'
  WHEN host LIKE '%ebay.ca' THEN 'EBAY_CA'
  WHEN host LIKE '%ebay.at' THEN 'EBAY_AT'
  WHEN host LIKE '%ebay.ie' THEN 'EBAY_IE'
  WHEN host LIKE '%ebay.ch' THEN 'EBAY_CH'
  WHEN host LIKE '%ebay.nl' THEN 'EBAY_NL'
  WHEN host LIKE '%ebay.be' THEN 'EBAY_BE'
  WHEN host LIKE '%ebay.pl' THEN 'EBAY_PL'
  WHEN currency = 'GBP' THEN 'EBAY_GB'
  WHEN currency = 'AUD' THEN 'EBAY_AU'
  WHEN currency = 'CAD' THEN 'EBAY_CA'
  WHEN currency = 'CHF' THEN 'EBAY_CH'
  WHEN currency = 'PLN' THEN 'EBAY_PL'
  WHEN currency = 'EUR' THEN 'EUR_UNRECORDED'
  WHEN marketplace_id = 'EBAY_MOTORS_US' THEN 'EBAY_MOTORS_US'
  ELSE 'EBAY_US'
END`;

export const SITE_LABELS: Record<string, string> = {
  EBAY_US: 'eBay US',
  EBAY_MOTORS_US: 'eBay Motors US',
  EBAY_GB: 'eBay UK',
  EBAY_DE: 'eBay Germany',
  EBAY_AU: 'eBay Australia',
  EBAY_CA: 'eBay Canada',
  EBAY_FR: 'eBay France',
  EBAY_IT: 'eBay Italy',
  EBAY_ES: 'eBay Spain',
  EBAY_AT: 'eBay Austria',
  EBAY_IE: 'eBay Ireland',
  EBAY_CH: 'eBay Switzerland',
  EBAY_NL: 'eBay Netherlands',
  EBAY_BE: 'eBay Belgium',
  EBAY_PL: 'eBay Poland',
  EUR_UNRECORDED: 'EUR site (not recorded)',
  PARTSBAZAR360: 'PartsBazar360',
};

export function siteLabel(site: string): string {
  return SITE_LABELS[site] ?? site;
}

/**
 * Units of each currency per 1 USD, used only for the approximate USD totals.
 * Reference values (late 2026, rounded); override any with
 * OVERVIEW_FX_USD_<CUR> or the publishing rate EBAY_FX_USD_<CUR>.
 */
export const REFERENCE_FX_PER_USD: Record<string, number> = {
  USD: 1,
  GBP: 0.76,
  EUR: 0.87,
  AUD: 1.52,
  CAD: 1.38,
  CHF: 0.8,
  PLN: 3.7,
};

export type FxTable = {
  perUsd: Record<string, number>;
  /** Currencies whose rate came from the environment rather than the reference table. */
  fromEnv: string[];
};

export function buildFxTable(
  env: (key: string) => string | undefined,
  currencies: Iterable<string>,
): FxTable {
  const perUsd: Record<string, number> = { ...REFERENCE_FX_PER_USD };
  const fromEnv: string[] = [];
  const wanted = new Set([...Object.keys(perUsd), ...currencies]);
  for (const cur of wanted) {
    if (cur === 'USD') continue;
    const raw =
      env(`OVERVIEW_FX_USD_${cur}`) ?? env(`EBAY_FX_USD_${cur}`) ?? undefined;
    const rate = raw === undefined ? NaN : Number(raw);
    if (Number.isFinite(rate) && rate > 0) {
      perUsd[cur] = rate;
      fromEnv.push(cur);
    }
  }
  return { perUsd, fromEnv: fromEnv.sort() };
}

/** Approximate USD value; currencies with no rate are left out and reported. */
export function toUsd(
  money: MoneyByCurrency,
  fx: FxTable,
): { usd: number; missing: string[] } {
  let usd = 0;
  const missing: string[] = [];
  for (const [cur, amount] of Object.entries(money)) {
    if (!amount) continue;
    const rate = fx.perUsd[cur];
    if (!rate) {
      missing.push(cur);
      continue;
    }
    usd += amount / rate;
  }
  return { usd: round2(usd), missing };
}

export function addMoney(
  into: MoneyByCurrency,
  currency: string | null | undefined,
  amount: number,
): void {
  if (!Number.isFinite(amount) || amount === 0) return;
  const cur = (currency || 'USD').toUpperCase();
  into[cur] = round2((into[cur] ?? 0) + amount);
}

export function mergeMoney(
  into: MoneyByCurrency,
  from: MoneyByCurrency,
): MoneyByCurrency {
  for (const [cur, amount] of Object.entries(from)) addMoney(into, cur, amount);
  return into;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** The overview period: last `days` days, and the same length just before it. */
export function overviewPeriod(
  days: number,
  now = new Date(),
): { days: number; from: Date; previousFrom: Date; to: Date } {
  const d = ALLOWED_PERIOD_DAYS.includes(days) ? days : 30;
  const ms = d * 24 * 60 * 60_000;
  const from = new Date(now.getTime() - ms);
  return {
    days: d,
    from,
    previousFrom: new Date(from.getTime() - ms),
    to: now,
  };
}

export const ALLOWED_PERIOD_DAYS = [7, 30, 90, 365];

/** A store's listing figures are stale when the mirror has not synced it for this long. */
export const LISTINGS_STALE_AFTER_MS = 8 * 24 * 60 * 60_000;

/** eBay account state → what the page shows. */
export function connectionState(
  channel: string,
  accountStatus: string | null | undefined,
): 'connected' | 'reconnect_required' | 'disabled' | 'not_connected' {
  if (channel !== 'ebay') return 'connected';
  if (!accountStatus) return 'not_connected';
  if (accountStatus === 'active') return 'connected';
  if (accountStatus === 'reconnect_required') return 'reconnect_required';
  return 'disabled';
}
