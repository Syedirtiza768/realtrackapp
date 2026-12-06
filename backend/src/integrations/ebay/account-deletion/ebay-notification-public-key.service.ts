import { Injectable, Logger } from '@nestjs/common';
import type { KeyObject } from 'node:crypto';
import { EbayAuthService } from '../../../channels/ebay/ebay-auth.service.js';
import { parseEbayPublicKey } from './ebay-account-deletion.util.js';

export interface EbayNotificationPublicKey {
  key: KeyObject;
  digest?: string;
}

/**
 * Fetches and caches the public keys eBay signs notifications with
 * (Notification API getPublicKey, application token). eBay recommends caching
 * each key for about an hour. Failed lookups are remembered briefly so a flood
 * of forged requests with random key ids cannot turn into a flood of eBay
 * API calls.
 */
@Injectable()
export class EbayNotificationPublicKeyService {
  private readonly logger = new Logger(EbayNotificationPublicKeyService.name);
  private readonly cache = new Map<
    string,
    { value: EbayNotificationPublicKey; expiresAt: number }
  >();
  private readonly failures = new Map<string, number>();
  private readonly inFlight = new Map<
    string,
    Promise<EbayNotificationPublicKey>
  >();

  static readonly TTL_MS = 60 * 60 * 1000;
  static readonly FAILURE_TTL_MS = 5 * 60 * 1000;
  static readonly MAX_ENTRIES = 50;

  constructor(private readonly auth: EbayAuthService) {}

  async getKey(kid: string): Promise<EbayNotificationPublicKey> {
    const now = Date.now();
    const cached = this.cache.get(kid);
    if (cached && cached.expiresAt > now) return cached.value;

    const failedAt = this.failures.get(kid);
    if (
      failedAt &&
      now - failedAt < EbayNotificationPublicKeyService.FAILURE_TTL_MS
    ) {
      throw new Error('public key lookup recently failed for this key id');
    }

    let pending = this.inFlight.get(kid);
    if (!pending) {
      pending = this.fetchKey(kid)
        .then((value) => {
          this.failures.delete(kid);
          if (this.cache.size >= EbayNotificationPublicKeyService.MAX_ENTRIES)
            this.cache.clear();
          this.cache.set(kid, {
            value,
            expiresAt: Date.now() + EbayNotificationPublicKeyService.TTL_MS,
          });
          return value;
        })
        .catch((err: unknown) => {
          if (
            this.failures.size >= EbayNotificationPublicKeyService.MAX_ENTRIES
          )
            this.failures.clear();
          this.failures.set(kid, Date.now());
          throw err;
        })
        .finally(() => this.inFlight.delete(kid));
      this.inFlight.set(kid, pending);
    }
    return pending;
  }

  private async fetchKey(kid: string): Promise<EbayNotificationPublicKey> {
    const url = `${this.auth.getApiBaseUrl()}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`;
    const request = async () =>
      fetch(url, {
        headers: {
          Authorization: `Bearer ${await this.auth.getApplicationToken()}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });

    let res = await request();
    if (res.status === 401) {
      // Cached application token was rejected: mint a new one once.
      this.auth.invalidateApplicationToken();
      res = await request();
    }
    if (res.status === 404) {
      throw new Error('eBay has no public key with this id (HTTP 404)');
    }
    if (!res.ok) {
      throw new Error(`eBay getPublicKey failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as {
      key?: unknown;
      digest?: unknown;
    };
    if (typeof data.key !== 'string' || !data.key) {
      throw new Error('eBay getPublicKey response has no key');
    }
    this.logger.log(`Cached eBay notification public key ${kid}`);
    return {
      key: parseEbayPublicKey(data.key),
      digest: typeof data.digest === 'string' ? data.digest : undefined,
    };
  }
}
