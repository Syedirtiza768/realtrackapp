import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { EbayAuthService } from '../../../channels/ebay/ebay-auth.service.js';

type AnalyticsRate = {
  limit?: number;
  remaining?: number;
  reset?: string;
};

type AnalyticsResponse = {
  rateLimits?: Array<{
    resources?: Array<{ name?: string; rates?: AnalyticsRate[] }>;
  }>;
};

type PublishCapacity = { remaining: number; limit: number; reset: Date };

/**
 * eBay meters Trading calls in pools named after one call each. Most call
 * names (GetItem, ReviseItem, GetSellerList, AddFixedPriceItem, ...) share
 * ONE 5,000/day pool, reported under every one of those names. AddItem has
 * its own 100,000/day pool (checked on prod 2026-12-16), and new listings are
 * created with AddItem, so creating and revising are checked separately.
 */
const SHARED_POOL_CALL = 'AddFixedPriceItem';
const CREATE_POOL_CALL = 'AddItem';

@Injectable()
export class EbayTradingQuotaService {
  /**
   * The last Analytics answer, reused for a minute. Every publish submission
   * checks the allowance; back-to-back submissions don't need a fresh call.
   */
  private cached: { rates: Map<string, AnalyticsRate>; at: number } | null =
    null;
  private static readonly CACHE_MS = 60_000;

  constructor(private readonly auth: EbayAuthService) {}

  /**
   * The shared Trading pool: revisions, reads, ends and the cross-store sale
   * sync all draw on it.
   */
  async getPublishCapacity(): Promise<PublishCapacity> {
    return this.capacityFor(SHARED_POOL_CALL);
  }

  /** The AddItem pool that new Trading listings are created from. */
  async getCreateCapacity(): Promise<PublishCapacity> {
    return this.capacityFor(CREATE_POOL_CALL);
  }

  private async capacityFor(callName: string): Promise<PublishCapacity> {
    try {
      const rates = await this.loadRates();
      const rate = rates.get(callName);
      const reset = new Date(rate?.reset ?? '');
      if (
        !rate ||
        !Number.isFinite(rate.limit) ||
        !Number.isFinite(rate.remaining) ||
        !Number.isFinite(reset.getTime())
      ) {
        throw new Error(`${callName} quota is missing from Analytics`);
      }
      return {
        remaining: Math.max(0, rate.remaining!),
        limit: rate.limit!,
        reset,
      };
    } catch {
      throw new ServiceUnavailableException(
        'eBay Trading API allowance is unavailable. Bulk publishing is paused until the allowance can be checked.',
      );
    }
  }

  private async loadRates(): Promise<Map<string, AnalyticsRate>> {
    if (
      this.cached &&
      Date.now() - this.cached.at < EbayTradingQuotaService.CACHE_MS
    ) {
      return this.cached.rates;
    }
    const token = await this.auth.getApplicationToken();
    const baseUrl = this.auth.getApiConfig().baseUrl;
    const response = await fetch(
      `${baseUrl}/developer/analytics/v1_beta/rate_limit/?api_name=tradingapi`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) throw new Error(`Analytics HTTP ${response.status}`);
    const body = (await response.json()) as AnalyticsResponse;
    const rates = new Map<string, AnalyticsRate>();
    for (const resource of body.rateLimits?.flatMap(
      (api) => api.resources ?? [],
    ) ?? []) {
      const rate = resource.rates?.[0];
      if (resource.name && rate) rates.set(resource.name, rate);
    }
    this.cached = { rates, at: Date.now() };
    return rates;
  }
}
