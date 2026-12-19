import { Injectable, Logger } from '@nestjs/common';
import { EbayBrowseApiService } from '../channels/ebay/ebay-browse-api.service.js';
import type { VinDecodeResult } from './vin-decode.service.js';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;

/**
 * One eBay marketplace result for a VIN lookup. These are other sellers' live
 * listings, shown for reference only. They are NOT saved: until 2026-12-19 this
 * service wrote them into listing_records (SKU `EBAY-<itemId>`, origin
 * pipeline_import, no organization), so they showed up in Catalog and Inventory
 * as if they were our own drafts. See docs/audits/2026-12-19-app-coherence-audit.md §6.
 *
 * The fields mirror the listing_records columns the VIN page and its XLSX export read.
 */
export interface EbayVinResult {
  id: string;
  source: 'ebay_browse';
  /** eBay item page, so the user can open the listing. */
  externalUrl: string | null;
  customLabelSku: string;
  title: string | null;
  categoryId: string | null;
  categoryName: string | null;
  startPrice: string | null;
  startPriceNum: number | null;
  quantity: string;
  quantityNum: number;
  conditionId: string | null;
  itemPhotoUrl: string | null;
  format: 'FIXED_PRICE';
  extractedMake: string | null;
  extractedModel: string | null;
  status: 'external';
}

/**
 * EbayVinSearchService — search the eBay Browse API for parts matching a
 * VIN-decoded vehicle. Results are kept in memory for 24 hours per VIN to save
 * Browse calls; nothing is written to the database.
 */
@Injectable()
export class EbayVinSearchService {
  private readonly logger = new Logger(EbayVinSearchService.name);
  private readonly cache = new Map<string, { at: number; rows: EbayVinResult[] }>();

  constructor(private readonly browseApi: EbayBrowseApiService) {}

  async search(vin: string, decoded: VinDecodeResult): Promise<EbayVinResult[]> {
    const key = vin.toUpperCase();
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.rows;

    const query = this.buildSearchQuery(decoded);
    if (!query) {
      this.logger.warn(`Cannot build eBay search query for VIN ${vin}: missing make/model`);
      return [];
    }

    try {
      const result = await this.browseApi.search({
        q: query,
        categoryIds: '6000', // eBay Motors
        filter: 'conditionIds:{1000|3000|4000|5000|6000}',
        limit: 50,
      });
      const rows: EbayVinResult[] = (result.itemSummaries ?? []).map((item) => ({
        id: `ebay:${item.itemId}`,
        source: 'ebay_browse',
        externalUrl: item.itemWebUrl ?? null,
        customLabelSku: `EBAY-${item.itemId}`,
        title: item.title ?? null,
        categoryId: item.categories?.[0]?.categoryId ?? null,
        categoryName: item.categories?.[0]?.categoryName ?? null,
        startPrice: item.price?.value ?? null,
        startPriceNum: item.price?.value ? parseFloat(item.price.value) : null,
        quantity: '1',
        quantityNum: 1,
        conditionId: item.conditionId ?? null,
        itemPhotoUrl: item.image?.imageUrl ?? null,
        format: 'FIXED_PRICE',
        extractedMake: decoded.make ?? null,
        extractedModel: decoded.model ?? null,
        status: 'external',
      }));
      this.logger.log(`eBay Browse returned ${rows.length} items for VIN ${vin} ("${query}")`);
      this.remember(key, rows);
      return rows;
    } catch (err: any) {
      this.logger.error(`eBay Browse API search failed for VIN ${vin}: ${err.message}`, err.stack);
      return [];
    }
  }

  private remember(key: string, rows: EbayVinResult[]) {
    if (this.cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { at: Date.now(), rows });
  }

  private buildSearchQuery(decoded: VinDecodeResult): string | null {
    const parts: string[] = [];
    if (decoded.year) parts.push(String(decoded.year));
    if (decoded.make) parts.push(decoded.make);
    if (decoded.model) parts.push(decoded.model);
    if (decoded.trim) parts.push(decoded.trim);
    parts.push('parts');
    return parts.length >= 3 ? parts.join(' ') : null;
  }
}
