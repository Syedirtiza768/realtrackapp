import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import type { User } from '../auth/entities/user.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { EbayCompatibilityPayload } from '../channels/ebay/ebay-api.types.js';
import { EbayCompatibilityReconciliationService } from '../channels/ebay/ebay-compatibility-reconciliation.service.js';
import { EbayPublishService } from '../channels/ebay/ebay-publish.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import {
  fitmentDataToCompatibilityPayload,
  isTemplatedCompatibilityHeld,
  selectPublishFitmentSource,
} from '../fitment/fitment-mvl.util.js';
import { EbayTradingQuotaService } from '../integrations/ebay/services/ebay-trading-quota.service.js';

export type LiveFitmentMarketplace = 'US' | 'GB' | 'DE' | 'AU';

const MARKETPLACE_ID: Record<LiveFitmentMarketplace, string> = {
  US: 'EBAY_MOTORS_US',
  GB: 'EBAY_GB',
  DE: 'EBAY_DE',
  AU: 'EBAY_AU',
};

/**
 * Trading calls kept back for order sync, cross-store sale sync and the
 * liveness pass: a revise is refused when the shared pool would drop below
 * this. A listing revise costs about 3 Trading calls (GetItem, ReviseItem,
 * GetItem) or 1 (GetItem verify after an Inventory offer update).
 */
export const LIVE_REVISE_TRADING_RESERVE = 1_500;
const CALLS_PER_LISTING = 3;

/**
 * The product's part numbers (MPN and the OEM list), letters and digits
 * only. Lists are split on commas, semicolons and bars but not on spaces, so
 * "A 202 626 07 11" stays one number. Shorter than 4 characters is ignored.
 */
export function productPartNumbers(product: {
  mpn?: string | null;
  oemPartNumber?: string | null;
}): string[] {
  const out = new Set<string>();
  for (const field of [product.mpn, product.oemPartNumber]) {
    for (const piece of String(field ?? '').split(/[,;|]+/)) {
      const n = piece.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (n.length >= 4) out.add(n);
    }
  }
  return [...out];
}

/** True when the listing title shows one of the part numbers (any notation). */
export function titleShowsPartNumber(
  title: string | null | undefined,
  partNumbers: string[],
): boolean {
  const t = String(title ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return partNumbers.some((pn) => t.includes(pn));
}

export interface LiveFitmentTarget {
  source: 'omni' | 'mirror';
  itemId: string;
  storeId: string;
  storeName: string | null;
  marketplaceId: string;
  sku: string;
  offerId: string | null;
  channelId: string | null;
  publishedListingId: string | null;
  title: string | null;
  /** The user may change listings in this store (operate access). */
  access: boolean;
  /**
   * Synced listings are matched by SKU only, and a SKU can be reused for a
   * different part: they are revised only when their title shows one of the
   * product's part numbers. Omni channels are linked to the product itself.
   */
  partNumberMatch: boolean;
  /** access, and (Omni channel or part number in the title). */
  revisable: boolean;
  skipReason?: string;
}

type TargetRow = Omit<
  LiveFitmentTarget,
  'source' | 'access' | 'partNumberMatch' | 'revisable' | 'skipReason'
>;

export interface LiveFitmentReviseResult {
  itemId: string;
  storeName: string | null;
  source: 'omni' | 'mirror';
  status: 'revised' | 'ended' | 'failed' | 'no_access' | 'skipped';
  message?: string;
}

/**
 * Revises the vehicle compatibility of live eBay listings to match a catalogue
 * product's publishable fitment (2026-12-19, for the MCP assistant and any
 * caller of POST /api/ebay-fitment/products/:id/revise).
 *
 * Revise only: an Inventory API listing gets its SKU compatibility and its
 * published offer updated; a Trading listing gets ReviseItem with the new
 * ItemCompatibilityList. Both are checked afterwards with GetItem. Unlike the
 * listing-optimization worker it never re-creates an offer or a SKU, so a
 * listing keeps its item id, watchers and sales history; a listing eBay does
 * not update is reported as failed instead.
 */
@Injectable()
export class LiveFitmentReviseService {
  private readonly logger = new Logger(LiveFitmentReviseService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(CatalogProduct)
    private readonly catalogRepo: Repository<CatalogProduct>,
    private readonly automotiveScope: AutomotiveAccessScopeService,
    private readonly storeAccess: StoreAccessService,
    private readonly publishService: EbayPublishService,
    private readonly reconciler: EbayCompatibilityReconciliationService,
    private readonly tradingQuota: EbayTradingQuotaService,
  ) {}

  /** The catalogue product, if it is in the user's automotive scope. */
  private async product(user: User, id: string): Promise<CatalogProduct> {
    const filter = await this.automotiveScope.buildFilter(user, 'p');
    const qb = this.catalogRepo
      .createQueryBuilder('p')
      .where('p.id = :id', { id });
    if (filter) qb.andWhere(filter.sql, filter.params);
    const product = await qb.getOne();
    if (!product) throw new NotFoundException('Catalogue product not found');
    return product;
  }

  /** Rows publishing would send now, without MVL re-promotion (no writes). */
  private previewRows(product: CatalogProduct): number {
    if (isTemplatedCompatibilityHeld(product.fitmentData)) return 0;
    const payload = fitmentDataToCompatibilityPayload(
      selectPublishFitmentSource(product.fitmentData, product.fitmentRows),
    );
    return payload?.compatibleProducts.length ?? 0;
  }

  async targets(
    user: User,
    productId: string,
    marketplace: LiveFitmentMarketplace,
  ): Promise<{
    product: {
      id: string;
      sku: string | null;
      title: string | null;
      partNumbers: string[];
    };
    compatibilityRows: number;
    targets: LiveFitmentTarget[];
  }> {
    const product = await this.product(user, productId);
    const marketplaceId = MARKETPLACE_ID[marketplace];
    const operate = await this.storeAccess.getStoreIdsAtLevel(user, 'operate');
    const partNumbers = productPartNumbers(product);
    const channels = await this.dataSource.query<TargetRow[]>(
      `SELECT elc.id AS "channelId", ca.primary_store_id AS "storeId", s.store_name AS "storeName",
              elc.marketplace_id AS "marketplaceId",
              COALESCE(elc.ebay_inventory_sku, elc.internal_sku, cp.sku) AS sku,
              elc.listing_id AS "itemId", elc.offer_id AS "offerId", epl.id AS "publishedListingId",
              COALESCE(epl.title, cp.title) AS title
         FROM ebay_listing_channels elc
         JOIN connected_ebay_accounts ca ON ca.id = elc.ebay_account_id
         JOIN catalog_products cp ON cp.id = elc.catalog_product_id
         LEFT JOIN stores s ON s.id = ca.primary_store_id
         LEFT JOIN ebay_published_listings epl
           ON epl.ebay_account_id = elc.ebay_account_id
          AND epl.marketplace_id = elc.marketplace_id
          AND epl.ebay_item_id = elc.listing_id
        WHERE elc.catalog_product_id = $1
          AND elc.listing_status = 'published'
          AND elc.listing_id IS NOT NULL
          AND elc.marketplace_id = $2
          AND COALESCE(elc.ebay_inventory_sku, elc.internal_sku, cp.sku) IS NOT NULL
        ORDER BY s.store_name, elc.listing_id`,
      [product.id, marketplaceId],
    );
    const seen = new Set(channels.map((c) => c.itemId));
    // Live listings Omni did not create (synced mirror), same SKU and site.
    const mirror = product.sku
      ? await this.dataSource.query<TargetRow[]>(
          `SELECT NULL AS "channelId", epl.store_id AS "storeId", s.store_name AS "storeName",
                  epl.marketplace_id AS "marketplaceId", epl.sku, epl.ebay_item_id AS "itemId",
                  epl.offer_id AS "offerId", epl.id AS "publishedListingId", epl.title
             FROM ebay_published_listings epl
             LEFT JOIN stores s ON s.id = epl.store_id
            WHERE epl.sku = $1 AND epl.listing_status = 'active'
              AND epl.marketplace_id = $2 AND epl.store_id IS NOT NULL
            ORDER BY s.store_name, epl.ebay_item_id`,
          [product.sku, marketplaceId],
        )
      : [];
    const targets: LiveFitmentTarget[] = [
      ...channels.map((t) => ({ ...t, source: 'omni' as const })),
      ...mirror
        .filter((t) => !seen.has(t.itemId))
        .map((t) => ({ ...t, source: 'mirror' as const })),
    ].map((t) => {
      const access = operate.has(t.storeId);
      const partNumberMatch =
        t.source === 'omni' || titleShowsPartNumber(t.title, partNumbers);
      const skipReason = !access
        ? 'no operate access to this store'
        : partNumberMatch
          ? undefined
          : partNumbers.length
            ? 'synced listing whose title does not show the product’s part number (the SKU may be reused for another part)'
            : 'synced listing, and the product has no part number to confirm it is the same part';
      return {
        ...t,
        access,
        partNumberMatch,
        revisable: access && partNumberMatch,
        ...(skipReason ? { skipReason } : {}),
      };
    });
    return {
      product: {
        id: product.id,
        sku: product.sku,
        title: product.title,
        partNumbers,
      },
      compatibilityRows: this.previewRows(product),
      targets,
    };
  }

  /**
   * Revises the given live listings (default: every listing of the product
   * in stores the user may operate). Refuses when there is nothing to send,
   * because an empty list would remove the listing's compatibility.
   */
  async revise(
    user: User,
    productId: string,
    marketplace: LiveFitmentMarketplace,
    itemIds?: string[],
  ): Promise<{
    productId: string;
    sku: string | null;
    compatibilityRows: number;
    results: LiveFitmentReviseResult[];
  }> {
    const { targets } = await this.targets(user, productId, marketplace);
    const product = await this.product(user, productId);
    const chosen = itemIds?.length
      ? targets.filter((t) => itemIds.includes(t.itemId))
      : targets;
    if (itemIds?.length && chosen.length !== new Set(itemIds).size) {
      throw new BadRequestException(
        'One or more item ids are not live listings of this product on this site',
      );
    }
    const expected: EbayCompatibilityPayload | undefined =
      await this.publishService.resolveCatalogCompatibility(product);
    if (!expected?.compatibleProducts.length) {
      throw new BadRequestException(
        'This product has no validated fitment rows; revising would remove the listings’ compatibility, so nothing was changed.',
      );
    }
    const allowed = chosen.filter((t) => t.revisable);
    if (allowed.length) {
      const pool = await this.tradingQuota.getPublishCapacity();
      const needed = allowed.length * CALLS_PER_LISTING;
      if (pool.remaining - needed < LIVE_REVISE_TRADING_RESERVE) {
        throw new ServiceUnavailableException(
          `eBay Trading API allowance is low (${pool.remaining} call(s) left in the shared pool; ${needed} needed, ${LIVE_REVISE_TRADING_RESERVE} kept for order sync). Try again after ${pool.reset.toISOString()}.`,
        );
      }
    }
    const results: LiveFitmentReviseResult[] = [];
    for (const target of chosen) {
      if (!target.access) {
        results.push({
          itemId: target.itemId,
          storeName: target.storeName,
          source: target.source,
          status: 'no_access',
          message: 'You do not have operate access to this store',
        });
        continue;
      }
      if (!target.revisable) {
        results.push({
          itemId: target.itemId,
          storeName: target.storeName,
          source: target.source,
          status: 'skipped',
          message: target.skipReason,
        });
        continue;
      }
      results.push(await this.reviseOne(target, expected));
    }
    this.logger.log(
      `Revised compatibility of ${product.sku ?? product.id} (${expected.compatibleProducts.length} rows) for user ${user.id}: ` +
        results.map((r) => `${r.itemId}=${r.status}`).join(', '),
    );
    return {
      productId: product.id,
      sku: product.sku,
      compatibilityRows: expected.compatibleProducts.length,
      results,
    };
  }

  private async reviseOne(
    target: LiveFitmentTarget,
    expected: EbayCompatibilityPayload,
  ): Promise<LiveFitmentReviseResult> {
    const base = {
      itemId: target.itemId,
      storeName: target.storeName,
      source: target.source,
    };
    try {
      if (target.offerId) {
        // Inventory API listing: the SKU's compatibility, then the offer,
        // which carries the change to the live listing; then what buyers see.
        await this.reconciler.syncInventory(
          target.storeId,
          target.sku,
          expected,
        );
        await this.reconciler.refreshPublishedOffer(
          target.storeId,
          target.offerId,
          target.sku,
          expected,
        );
        await this.reconciler.verifyLiveListing(
          target.storeId,
          target.itemId,
          target.marketplaceId,
          target.sku,
          expected,
        );
      } else {
        await this.reconciler.syncLiveListing(
          target.storeId,
          target.itemId,
          target.marketplaceId,
          target.sku,
          expected,
        );
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('not allowed to revise ended listings')) {
        return {
          ...base,
          status: 'ended',
          message: 'The listing has ended on eBay',
        };
      }
      return {
        ...base,
        status: 'failed',
        message: message.includes('compatibility verification failed')
          ? 'eBay accepted the update but still shows the old compatibility; nothing was re-created. Repair it from Omni Core if needed.'
          : message.slice(0, 300),
      };
    }
    if (target.channelId) {
      await this.dataSource.query(
        `UPDATE ebay_listing_channels SET last_revised_at = NOW(), last_synced_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [target.channelId],
      );
    }
    if (target.publishedListingId) {
      await this.dataSource.query(
        `UPDATE ebay_published_listings SET compatibility = $1::jsonb, last_synced_at = NOW(), updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(expected), target.publishedListingId],
      );
    }
    return { ...base, status: 'revised' };
  }
}
