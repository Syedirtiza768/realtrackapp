import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  SalvageosPolicies,
  SalvageosProduct,
} from './salvageos-payload.js';

export interface SalvageosResult {
  sku: string;
  status: 'created' | 'updated' | 'error' | 'skipped';
  errors?: string[];
}

const DEFAULT_URL = 'https://marketplaces.sellerpundit.com';

/** The Salvage OS "Irtza" product API. */
@Injectable()
export class SalvageosClient {
  constructor(private readonly config: ConfigService) {}

  private key(): string {
    return this.config.get<string>('SALVAGEOS_IRTZA_API_KEY', '').trim();
  }

  private baseUrl(): string {
    const url =
      this.config.get<string>('SALVAGEOS_IRTZA_URL', '').trim() || DEFAULT_URL;
    return url.replace(/\/+$/, '');
  }

  configured(): boolean {
    return Boolean(this.key());
  }

  /** The stored product, or null when Salvage OS has no such SKU. */
  async find(sku: string): Promise<{ enrichment_source?: string } | null> {
    const { status, body } = await this.request(
      'GET',
      `/irtza/products/${encodeURIComponent(sku)}`,
    );
    if (status === 200) {
      return (body.data ?? {}) as { enrichment_source?: string };
    }
    // Any other 404 means the address is wrong, not that the SKU is new.
    if (status === 404 && body.message === 'Product not found') return null;
    throw new Error(`Salvage OS answered ${status} looking up a SKU`);
  }

  /** The policy names a product may carry: those of the reference (Blackline) accounts. */
  async policies(): Promise<SalvageosPolicies> {
    const { status, body } = await this.request(
      'GET',
      '/irtza/seller-profiles',
    );
    const data = body.data as Record<string, unknown> | undefined;
    const names = (key: string): string[] => {
      const list = data?.[key];
      if (status !== 200 || !Array.isArray(list)) {
        throw new Error(`Salvage OS answered ${status} listing ${key}`);
      }
      return (list as Array<{ name?: unknown }>)
        .map((policy) => policy?.name)
        .filter((n): n is string => typeof n === 'string' && n.trim() !== '');
    };
    return {
      shipping_policy: names('shipping_policies'),
      return_policy: names('return_policies'),
      payment_policy: names('payment_policies'),
    };
  }

  async send(products: SalvageosProduct[]): Promise<SalvageosResult[]> {
    const { status, body } = await this.request('POST', '/irtza/products', {
      products,
    });
    if (!Array.isArray(body.results)) {
      throw new Error(`Salvage OS answered ${status} to a batch of products`);
    }
    return body.results as SalvageosResult[];
  }

  private async request(
    method: string,
    path: string,
    payload?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(this.baseUrl() + path, {
      method,
      headers: {
        'x-api-key': this.key(),
        'Content-Type': 'application/json',
      },
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'manual', // never carry the key to another address
      signal: AbortSignal.timeout(180_000),
    });
    const body = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    return { status: response.status, body };
  }
}
