import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ConnectedEbayAccount } from '../../integrations/ebay/entities/connected-ebay-account.entity.js';
import type { Store } from '../entities/store.entity.js';
import { resolveMarketplaceId } from './ebay-marketplace-headers.util.js';

/** What a publish sent to eBay, as far as Omni's copy keeps it. */
export type PublishedCopy = {
  /** eBay item number. */
  item: string;
  offerId?: string;
  /** Seller SKU on eBay. */
  sku: string;
  /** The catalogue product or listing the publish was asked for. */
  sourceId: string;
  title: string;
  categoryId: string;
  price: number;
  currency: string;
  quantity: number;
  imageUrls: string[];
  itemSpecifics: Record<string, string[]>;
};

/**
 * Puts a listing into Omni's copy of eBay (ebay_published_listings) as soon as
 * it is published. Before 2026-12-21 it only got there with the next read of
 * the whole store, days later, so "Live on eBay" and Published Listings did
 * not show it.
 *
 * It is filed under the marketplace the store read uses: under another one the
 * next read would add the same listing a second time.
 */
@Injectable()
export class EbayPublishedCopyService {
  private readonly logger = new Logger(EbayPublishedCopyService.name);

  constructor(private readonly db: DataSource) {}

  /** Never throws: the listing is live whatever happens to the copy. */
  async record(
    store: Store,
    account: ConnectedEbayAccount,
    p: PublishedCopy,
  ): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO ebay_published_listings AS l
           (organization_id, ebay_account_id, store_id, marketplace_id, ebay_item_id, offer_id, sku, title, category_id,
            price, currency, quantity_available, listing_status, listing_format, listing_url, image_urls, item_specifics,
            account_display_name, ebay_start_time, last_synced_at, catalog_product_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'fixed_price', $14, $15::jsonb, $16::jsonb, $17, now(), now(),
            COALESCE((SELECT id FROM catalog_products WHERE id::text = $18),
                     (SELECT id FROM catalog_products WHERE sku = $7 ORDER BY id LIMIT 1)))
         ON CONFLICT (ebay_account_id, marketplace_id, ebay_item_id) WHERE ebay_item_id IS NOT NULL DO UPDATE
           SET offer_id = COALESCE(EXCLUDED.offer_id, l.offer_id), sku = EXCLUDED.sku, title = EXCLUDED.title,
               category_id = EXCLUDED.category_id, price = EXCLUDED.price, currency = EXCLUDED.currency,
               quantity_available = EXCLUDED.quantity_available, listing_status = EXCLUDED.listing_status,
               image_urls = EXCLUDED.image_urls, item_specifics = EXCLUDED.item_specifics,
               catalog_product_id = COALESCE(l.catalog_product_id, EXCLUDED.catalog_product_id),
               last_synced_at = now(), updated_at = now()`,
        [
          store.organizationId ?? account.organizationId,
          account.id,
          store.id,
          resolveMarketplaceId(store),
          p.item,
          p.offerId ?? null,
          p.sku,
          p.title,
          p.categoryId,
          p.price,
          p.currency,
          p.quantity,
          p.quantity > 0 ? 'active' : 'out_of_stock',
          `https://www.ebay.com/itm/${p.item}`,
          JSON.stringify(p.imageUrls),
          JSON.stringify(p.itemSpecifics),
          account.accountDisplayName ?? null,
          p.sourceId,
        ],
      );
    } catch (err) {
      this.logger.warn(
        `eBay item ${p.item} was published, but not added to Omni's copy of ${store.storeName}: ${(err as Error).message}`,
      );
    }
  }
}
