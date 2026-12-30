import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { EbayAuthService } from '../../../channels/ebay/ebay-auth.service.js';

interface Rate {
  limit?: number;
  remaining?: number;
  reset?: string;
  timeWindow?: number;
}

interface Analytics {
  rateLimits?: Array<{
    apiName?: string;
    resources?: Array<{ name?: string; rates?: Rate[] }>;
  }>;
}

export interface EbayQuota {
  key: string;
  label: string;
  used: number;
  limit: number;
  remaining: number;
  reset: string | null;
}

/** The daily pools the app lives on; every eBay store shares them. */
const POOLS = [
  { key: 'browse', label: 'Search (Browse)', api: /^browse$/i, resource: /^buy\.browse$/i },
  { key: 'taxonomy', label: 'Categories (Taxonomy)', api: /^taxonomy$/i, resource: /^commerce\.taxonomy$/i },
  { key: 'trading', label: 'Listing changes (Trading)', api: /^tradingapi$/i, resource: /^AddFixedPriceItem$/ },
  { key: 'create', label: 'New listings (AddItem)', api: /^tradingapi$/i, resource: /^AddItem$/ },
];
const DAY_SECONDS = 86_400;

export function readQuotas(body: Analytics): EbayQuota[] {
  return POOLS.flatMap(({ key, label, api, resource }) => {
    const resources = (body.rateLimits ?? [])
      .filter((r) => api.test(r.apiName ?? ''))
      .flatMap((r) => r.resources ?? []);
    const rates = resources.find((r) => resource.test(r.name ?? ''))?.rates ?? [];
    const rate = rates.find((r) => r.timeWindow === DAY_SECONDS) ?? rates[0];
    if (!rate || !Number.isFinite(rate.limit) || !Number.isFinite(rate.remaining)) return [];
    const remaining = Math.max(0, rate.remaining!);
    return [{
      key,
      label,
      limit: rate.limit!,
      remaining,
      used: Math.max(0, rate.limit! - remaining),
      reset: rate.reset ?? null,
    }];
  });
}

/** What is left today of eBay's call limits, as eBay counts them. */
@Injectable()
export class EbayQuotaService {
  private static readonly CACHE_MS = 60_000;
  private last: { at: number; answer: Promise<EbayQuota[]> } | null = null;

  constructor(private readonly auth: EbayAuthService) {}

  async today(): Promise<{ checkedAt: string; quotas: EbayQuota[] }> {
    if (!this.last || Date.now() - this.last.at > EbayQuotaService.CACHE_MS) {
      this.last = { at: Date.now(), answer: this.load() };
    }
    const { at, answer } = this.last;
    try {
      return { checkedAt: new Date(at).toISOString(), quotas: await answer };
    } catch {
      this.last = null;
      throw new ServiceUnavailableException('eBay did not say how much of the daily limit is left');
    }
  }

  private async load(): Promise<EbayQuota[]> {
    const token = await this.auth.getApplicationToken();
    const response = await fetch(
      `${this.auth.getApiConfig().baseUrl}/developer/analytics/v1_beta/rate_limit/`,
      {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) throw new Error(`Analytics HTTP ${response.status}`);
    return readQuotas((await response.json()) as Analytics);
  }
}
