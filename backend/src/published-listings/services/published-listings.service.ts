import {
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Brackets, In, SelectQueryBuilder } from 'typeorm';
import { User } from '../../auth/entities/user.entity.js';
import { ChannelWebhookLog } from '../../channels/entities/channel-webhook-log.entity.js';
import { Store } from '../../channels/entities/store.entity.js';
import { StoreAccessService } from '../../channels/store-access.service.js';
import { CatalogProduct } from '../../catalog-import/entities/catalog-product.entity.js';
import { ConnectedEbayAccount } from '../../integrations/ebay/entities/connected-ebay-account.entity.js';
import { EbayPublishedListing } from '../entities/ebay-published-listing.entity.js';
import { EbayPublishedListingSyncLog } from '../entities/ebay-published-listing-sync-log.entity.js';
import type {
  PrimemotiveSaleWebhookDto,
  PublishedListingsQueryDto,
} from '../dto/published-listings.dto.js';
import {
  EBAY_STORE_SLUG_ALIASES,
  isAllStoresSlugQuery,
  parseStoreSlugQuery,
  resolveDefaultPublishedListingsStoreSlugs,
} from '../store-slug.util.js';
import {
  toPublishedListingApiResponse,
  toPublishedListingCatalogData,
  type PublishedListingApiResponse,
} from '../published-listings-response.util.js';
import { PublishedListingsEnrichmentService } from './published-listings-enrichment.service.js';
import { PublishedListingsHealthService } from './published-listings-health.service.js';
import { preferRicherImageUrls } from '../../channels/ebay/ebay-listing-images.util.js';
import { payloadHash, verifyWebhook } from '../../integrations/motoark/webhook-signature.js';

/** Listings older than this relative to the account's last successful sync are not "live". */
export const LIVE_SYNC_SKEW_MS = 6 * 60 * 60 * 1000;

/**
 * Default sync freshness window. Production may lengthen this to match its
 * scheduled full-refresh cadence (for example, weekly plus a one-day grace).
 */
const STORE_SYNC_STALE_AFTER_HOURS = Math.max(
  1,
  Number(process.env.PUBLISHED_LISTINGS_SYNC_STALE_AFTER_HOURS ?? 24) || 24,
);
const STORE_SYNC_STALE_MS = STORE_SYNC_STALE_AFTER_HOURS * 60 * 60 * 1000;

// Whole-organisation counts and summaries are cached briefly. Each is a pass over
// ebay_published_listings, and the published state only moves with the sync.
const PUBLISHED_READ_CACHE_TTL_MS = 60_000;
const PUBLISHED_READ_CACHE_MAX_ENTRIES = 200;

export interface PublishedListingStoreSummary {
  storeId: string;
  storeSlug: string | null;
  name: string;
  activeListingCount: number;
  endedListingCount: number;
  lastSyncedAt: string | null;
  syncStatus: 'ok' | 'stale' | 'failed' | 'never_synced' | 'inactive';
  ebayAccountId: string | null;
  connectionStatus: string | null;
}

export interface PublishedListingsSyncStatusResponse {
  organizationId: string;
  globalActiveCount: number;
  stores: Array<{
    storeId: string;
    storeSlug: string | null;
    name: string;
    activeCount: number;
    endedCount: number;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
    lastError: string | null;
    syncStatus: PublishedListingStoreSummary['syncStatus'];
    healthFlags: string[];
  }>;
  generatedAt: string;
}

@Injectable()
export class PublishedListingsService {
  constructor(
    @InjectRepository(EbayPublishedListing)
    private readonly listingRepo: Repository<EbayPublishedListing>,
    @InjectRepository(CatalogProduct)
    private readonly catalogProductRepo: Repository<CatalogProduct>,
    @InjectRepository(ChannelWebhookLog)
    private readonly webhookLogRepo: Repository<ChannelWebhookLog>,
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    @InjectRepository(ConnectedEbayAccount)
    private readonly accountRepo: Repository<ConnectedEbayAccount>,
    @InjectRepository(EbayPublishedListingSyncLog)
    private readonly syncLogRepo: Repository<EbayPublishedListingSyncLog>,
    private readonly storeAccess: StoreAccessService,
    private readonly enrichment: PublishedListingsEnrichmentService,
    private readonly health: PublishedListingsHealthService,
  ) {}

  async resolvePrimemotiveStoreId(organizationId: string): Promise<string> {
    const [organizationStores, accounts, listingStoreRows] = await Promise.all([
      this.storeRepo.find({ where: { organizationId, channel: 'ebay' } }),
      this.accountRepo.find({
        where: { organizationId },
        relations: ['primaryStore'],
      }),
      this.listingRepo
        .createQueryBuilder('listing')
        .innerJoin(Store, 'store', 'store.id = listing.storeId')
        .select('DISTINCT store.id', 'storeId')
        .where('listing.organizationId = :organizationId', {
          organizationId,
        })
        .andWhere('store.channel = :channel', { channel: 'ebay' })
        .andWhere('LOWER(BTRIM(store.store_name)) = :storeName', {
          storeName: 'primemotive',
        })
        .getRawMany<{ storeId: string }>(),
    ]);

    const matchesPrimemotive = (store: Store | null | undefined) =>
      store?.channel === 'ebay' &&
      store.storeName.trim().toLowerCase() === 'primemotive';
    const storeIds = new Set<string>([
      ...organizationStores.filter(matchesPrimemotive).map((store) => store.id),
      ...accounts
        .map((account) => account.primaryStore)
        .filter(matchesPrimemotive)
        .map((store) => store.id),
      ...listingStoreRows.map((row) => row.storeId),
    ]);

    if (storeIds.size === 0) {
      throw new NotFoundException(
        'Primemotive eBay store was not found for this organization',
      );
    }
    if (storeIds.size > 1) {
      throw new ConflictException(
        'Multiple Primemotive eBay stores were found for this organization',
      );
    }
    return [...storeIds][0];
  }

  async listPrimemotive(
    organizationId: string,
    user: User,
    query: PublishedListingsQueryDto,
  ): Promise<{
    items: Array<EbayPublishedListing | PublishedListingApiResponse>;
    total: number;
    page: number;
    limit: number;
    nextId?: string;
    hasMore?: boolean;
  }> {
    const storeId = await this.resolvePrimemotiveStoreId(organizationId);

    // The dedicated feed is always scoped to the database store association.
    // Ignore caller-provided store filters so they cannot broaden or redirect it.
    return this.list(
      organizationId,
      user,
      {
        ...query,
        storeId,
        storeSlug: undefined,
        // This integration is a database snapshot of listings that are marked
        // active in RealTrackApp; caller filters must not broaden the scope.
        status: 'all',
      },
      { requirePublishedActiveRecord: true },
    );
  }

  async reconcilePim(organizationId: string, user: User, storeId: string, skus: string[]) {
    const accessibleStores = await this.storeAccess.getAccessibleStoreIds(user);
    if (!user.storeAccessAll && !accessibleStores.has(storeId))
      throw new NotFoundException('eBay store was not found');
    const store = await this.storeRepo.findOneBy({ id: storeId, organizationId, channel: 'ebay' });
    if (!store) throw new NotFoundException('eBay store was not found');
    const input = new Map<string, number>();
    for (const sku of skus.map((value) => value.trim())) input.set(sku, (input.get(sku) ?? 0) + 1);
    const { statusCounts, overlaps } = await this.listingRepo.manager.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const mirror = manager.getRepository(EbayPublishedListing).createQueryBuilder('l')
          .where('l.organizationId = :organizationId AND l.storeId = :storeId', { organizationId, storeId });
        const statusCounts = await mirror.clone().select('l.listingStatus', 'status').addSelect('count(*)::int', 'count')
          .groupBy('l.listingStatus').getRawMany<{ status: string; count: number }>();
        const overlaps = await mirror.clone().andWhere('l.sku = ANY(CAST(:skus AS text[]))', { skus: [...input.keys()] })
          .select('l.sku', 'sku').addSelect('l.ebayItemId', 'itemId')
          .addSelect('l.listingStatus', 'status').addSelect('l.marketplaceId', 'marketplace')
          .addSelect('l.price', 'price').addSelect('l.currency', 'currency')
          .orderBy('l.sku', 'ASC').addOrderBy('l.id', 'ASC')
          .getRawMany<{ sku: string; itemId: string | null; status: string; marketplace: string; price: string | null; currency: string }>();
        return { statusCounts, overlaps };
      },
    );
    const bySku = new Map<string, typeof overlaps>();
    for (const match of overlaps) {
      const group = bySku.get(match.sku) ?? [];
      group.push(match);
      bySku.set(match.sku, group);
    }
    const mirrored = statusCounts.reduce((total, group) => total + group.count, 0);
    return {
      storeId,
      statusCounts,
      mirrored,
      mirrorRowsWithoutIncomingSku: mirrored - overlaps.length,
      incoming: skus.length,
      uniqueIncoming: input.size,
      overlappingSkus: bySku.size,
      rows: [...input].map(([sku, incomingCount]) => ({
        sku, incomingCount, matches: bySku.get(sku) ?? [],
      })),
    };
  }

  async list(
    organizationId: string,
    user: User,
    query: PublishedListingsQueryDto,
    constraints: {
      requirePublishedActiveRecord?: boolean;
    } = {},
  ): Promise<{
    items: Array<EbayPublishedListing | PublishedListingApiResponse>;
    total: number;
    page: number;
    limit: number;
    nextId?: string;
    hasMore?: boolean;
  }> {
    const accessibleStores = await this.storeAccess.getAccessibleStoreIds(user);
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 200);
    const offset = (page - 1) * limit;

    const qb = await this.buildListQuery(
      organizationId,
      user,
      query,
      accessibleStores,
      constraints.requirePublishedActiveRecord,
    );
    if (query.afterId) {
      if (!constraints.requirePublishedActiveRecord || page !== 1 || query.sortBy || query.sortDir) throw new BadRequestException('afterId requires the dedicated Primemotive feed without page/sort overrides');
      qb.andWhere('l.id > :afterId', { afterId: query.afterId }).orderBy('l.id', 'ASC');
    }
    // offset/limit rather than skip/take: with a join, skip/take wraps the query in a
    // DISTINCT subquery. The account join is many-to-one, so the rows are identical.
    const countQb = qb.clone().orderBy().select('COUNT(*)', 'cnt');
    const [items, total] = await Promise.all([
      qb.clone().offset(query.afterId ? 0 : offset).limit(limit).getMany(),
      // The Primemotive cursor reports hasMore from this count, so it is never cached.
      query.afterId ? this.countRows(countQb) : this.cachedRead(countQb, (count) => this.countRows(count)),
    ]);
    const cursor = query.afterId ? { nextId: items.at(-1)?.id ?? query.afterId, hasMore: total > items.length } : {};
    if (query.includeCatalogData !== 'true') {
      return { items, total, page, limit, ...cursor };
    }

    const catalogProducts = await this.loadCatalogProducts(
      items
        .map((listing) => listing.catalogProductId)
        .filter((id): id is string => Boolean(id)),
      organizationId,
    );
    const catalogById = new Map(catalogProducts.map((product) => [product.id, product]));
    return {
      items: items.map((listing) =>
        toPublishedListingApiResponse(listing, {
          includeCatalogData: true,
          catalogData: listing.catalogProductId
            ? catalogById.has(listing.catalogProductId)
              ? toPublishedListingCatalogData(
                  catalogById.get(listing.catalogProductId)!,
                )
              : null
            : null,
        }),
      ),
      total,
      page,
      limit,
      ...cursor,
    };
  }

  async recordPrimemotiveSaleEvent(
    organizationId: string,
    user: User,
    dto: PrimemotiveSaleWebhookDto,
    rawBody: Buffer,
    timestampHeader?: string,
    signatureHeader?: string,
  ) {
    verifyWebhook(process.env.PRIMEMOTIVE_SALES_WEBHOOK_SECRET, rawBody, timestampHeader, signatureHeader);

    const listing = await this.listingRepo.findOne({
      where: { id: dto.listingId, organizationId },
      relations: ['store'],
    });
    if (
      !listing?.store ||
      listing.store.channel !== 'ebay' ||
      listing.store.storeName.trim().toLowerCase() !== 'primemotive'
    ) {
      throw new NotFoundException('Primemotive published listing not found');
    }
    await this.assertListingAccess(user, listing.storeId);

    const externalId = `${organizationId}:${dto.eventId}`;
    const payload = {
      organizationId,
      storeId: listing.storeId,
      listingId: listing.id,
      eventId: dto.eventId,
      eventType: dto.eventType,
      soldAt: dto.soldAt,
      quantity: dto.quantity,
      externalOrderId: dto.externalOrderId,
      unitPrice: dto.unitPrice,
      currency: dto.currency,
    };
    const hash = payloadHash(payload);
    return this.webhookLogRepo.manager.transaction(async em => {
      await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`primemotive-sale:${externalId}`]);
      const [receipt] = await em.query('SELECT * FROM primemotive_sale_receipts WHERE organization_id=$1 AND event_id=$2', [organizationId, dto.eventId]);
      if (receipt) {
        if (receipt.payload_hash !== hash) throw new ConflictException('Event ID was already used with a different payload');
        return { status: 'duplicate', eventId: dto.eventId, listingId: receipt.listing_id, receivedAt: new Date(receipt.received_at).toISOString() };
      }
      const logs = em.getRepository(ChannelWebhookLog);
      const existing = await logs.findOne({ where: { channel: 'primemotive', eventType: 'listing.sold', externalId } });
      if (existing && payloadHash(existing.payload) !== hash) throw new ConflictException('Event ID was already used with a different payload');
      const receivedAt = existing?.createdAt ?? new Date();
      await em.query('INSERT INTO primemotive_sale_receipts(organization_id,event_id,listing_id,payload_hash,received_at) VALUES($1,$2,$3,$4,$5)', [organizationId, dto.eventId, listing.id, hash, receivedAt]);
      if (!existing) await logs.save(logs.create({ channel: 'primemotive', eventType: dto.eventType, externalId, payload, processingStatus: 'processed', processedAt: receivedAt }));
      return { status: existing ? 'duplicate' : 'accepted', eventId: dto.eventId, listingId: listing.id, receivedAt: receivedAt.toISOString() };
    });
  }

  async listPrimemotiveSalesEvents(
    organizationId: string,
    user: User,
    query: PublishedListingsQueryDto,
  ) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 200);
    const qb = this.webhookLogRepo
      .createQueryBuilder('event')
      .where('event.channel = :channel', { channel: 'primemotive' })
      .andWhere('event.eventType = :eventType', { eventType: 'listing.sold' })
      .andWhere("event.payload ->> 'organizationId' = :organizationId", {
        organizationId,
      });

    if (!user.storeAccessAll) {
      const accessibleStores = await this.storeAccess.getAccessibleStoreIds(user);
      if (accessibleStores.size === 0) {
        qb.andWhere('1 = 0');
      } else {
        qb.andWhere("event.payload ->> 'storeId' IN (:...storeIds)", {
          storeIds: [...accessibleStores],
        });
      }
    }

    const [items, total] = await qb
      .orderBy('event.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { items, total, page, limit };
  }

  async exportCsv(
    organizationId: string,
    user: User,
    query: PublishedListingsQueryDto,
  ): Promise<string> {
    const accessibleStores = await this.storeAccess.getAccessibleStoreIds(user);
    const exportQuery = { ...query, status: query.status ?? 'all' };
    const qb = await this.buildListQuery(
      organizationId,
      user,
      exportQuery,
      accessibleStores,
    );
    const exportPage = query.page ?? 1;
    const exportPageSize = 10000;
    qb.skip((exportPage - 1) * exportPageSize).take(exportPageSize);

    const items = await qb.getMany();

    const headers = [
      'eBay Item ID',
      'Title',
      'SKU',
      'Price',
      'Currency',
      'Qty Available',
      'Qty Sold',
      'Status',
      'Format',
      'Condition',
      'Category',
      'Store',
      'Account',
      'Marketplace',
      'eBay Site',
      'Listing URL',
      'Brand',
      'MPN',
      'OE Numbers',
      'Listed From',
      'Listed Until',
      'Last Synced',
    ];

    const escape = (v: unknown) => {
      if (v == null) return '';
      const s = String(v);
      if (s.includes(',') || s.includes('"') || s.includes('\n'))
        return `"${s.replace(/"/g, '""')}"`;
      return s;
    };

    const rows = items.map((r) => {
      const specifics = r.itemSpecifics ?? {};
      const brand = this.firstSpecificFromItem(specifics, [
        'brand',
        'manufacturer',
        'marque',
      ]);
      const mpn = this.firstSpecificFromItem(specifics, [
        'manufacturer part number',
        'mpn',
        'mfr part number',
        'manufacturer part no',
      ]);
      const oeNumbers = this.allSpecificsFromItem(specifics, [
        'oe/oem number',
        'oem number',
        'oe number',
        'oe/oem part number',
        'interchange part number',
        'other part number',
      ]);

      return [
        escape(r.ebayItemId),
        escape(r.title),
        escape(r.sku),
        escape(r.price),
        escape(r.currency),
        escape(r.quantityAvailable),
        escape(r.quantitySold),
        escape(r.listingStatus),
        escape(r.listingFormat),
        escape(r.condition),
        escape(r.categoryName),
        escape(r.accountDisplayName),
        escape(r.accountDisplayName),
        escape(r.marketplaceId),
        escape(r.listingSite),
        escape(r.listingUrl),
        escape(brand),
        escape(mpn),
        escape(oeNumbers.join('; ')),
        escape(r.ebayStartTime),
        escape(r.ebayEndTime),
        escape(r.lastSyncedAt),
      ].join(',');
    });

    return [headers.join(','), ...rows].join('\n');
  }

  private firstSpecificFromItem(
    specifics: Record<string, string[]>,
    keys: string[],
  ): string | null {
    const entries = Object.entries(specifics ?? {});
    for (const want of keys) {
      const hit = entries.find(([k]) => k.trim().toLowerCase() === want);
      const vals = hit?.[1];
      if (Array.isArray(vals)) {
        const v = vals.find((x) => typeof x === 'string' && x.trim());
        if (v?.trim()) return v.trim();
      }
    }
    return null;
  }

  private allSpecificsFromItem(
    specifics: Record<string, string[]>,
    keys: string[],
  ): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const entries = Object.entries(specifics ?? {});
    for (const want of keys) {
      const hit = entries.find(([k]) => k.trim().toLowerCase() === want);
      const vals = hit?.[1];
      if (Array.isArray(vals)) {
        for (const v of vals) {
          if (typeof v === 'string' && v.trim()) {
            const key = v.trim().toLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              out.push(v.trim());
            }
          }
        }
      }
    }
    return out;
  }

  private readonly readCache = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

  /** Runs `read` once per SQL text and bound parameters within the TTL. The parameters carry the organisation and store scope, so scopes never share a cache entry. */
  private cachedRead<T>(
    qb: SelectQueryBuilder<EbayPublishedListing>,
    read: (query: SelectQueryBuilder<EbayPublishedListing>) => Promise<T>,
  ): Promise<T> {
    const key = JSON.stringify(qb.getQueryAndParameters());
    const now = Date.now();
    const hit = this.readCache.get(key);
    if (hit && hit.expiresAt > now) return hit.value as Promise<T>;
    if (this.readCache.size >= PUBLISHED_READ_CACHE_MAX_ENTRIES) {
      for (const [cacheKey, entry] of this.readCache) if (entry.expiresAt <= now) this.readCache.delete(cacheKey);
      if (this.readCache.size >= PUBLISHED_READ_CACHE_MAX_ENTRIES) this.readCache.clear();
    }
    const value = read(qb);
    value.catch(() => this.readCache.delete(key));
    this.readCache.set(key, { expiresAt: now + PUBLISHED_READ_CACHE_TTL_MS, value });
    return value;
  }

  private async countRows(qb: SelectQueryBuilder<EbayPublishedListing>): Promise<number> {
    const row = await qb.getRawOne<{ cnt: string }>();
    return Number(row?.cnt) || 0;
  }

  private async buildListQuery(
    organizationId: string,
    user: User,
    query: PublishedListingsQueryDto,
    accessibleStores: Set<string>,
    requirePublishedActiveRecord = false,
  ) {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .innerJoin(ConnectedEbayAccount, 'cea', 'cea.id = l.ebayAccountId')
      .where('l.organizationId = :organizationId', { organizationId });

    if (!user.storeAccessAll) {
      if (accessibleStores.size === 0) {
        qb.andWhere('1 = 0');
      } else {
        qb.andWhere('l.storeId IN (:...storeIds)', {
          storeIds: [...accessibleStores],
        });
      }
    }

    if (query.ebayAccountId) {
      qb.andWhere('l.ebayAccountId = :ebayAccountId', {
        ebayAccountId: query.ebayAccountId,
      });
    }
    if (query.storeId) {
      qb.andWhere('l.storeId = :storeId', { storeId: query.storeId });
    }
    if (requirePublishedActiveRecord) {
      qb.andWhere("l.listingStatus = 'active'")
        .andWhere('l.ebayItemId IS NOT NULL')
        .andWhere("BTRIM(l.ebayItemId) <> ''");
    }
    // Default scope: Blackline + Salvage only (unless storeId / storeSlug=all / explicit slug).
    const slugStoreIds = await this.resolveStoreSlugIds(
      organizationId,
      this.resolveListStoreSlugFilter(query),
    );
    if (slugStoreIds) {
      if (slugStoreIds.length === 0) {
        qb.andWhere('1 = 0');
      } else {
        qb.andWhere('l.storeId IN (:...slugStoreIds)', { slugStoreIds });
      }
    }

    if (query.offerId) {
      qb.andWhere('l.offerId = :offerId', { offerId: query.offerId });
    }
    if (query.marketplaceId) {
      qb.andWhere('l.marketplaceId = :marketplaceId', {
        marketplaceId: query.marketplaceId,
      });
    }
    if (query.site === 'other') {
      qb.andWhere("l.listingSite <> 'US'");
    } else if (query.site) {
      qb.andWhere('l.listingSite = :site', { site: query.site.toUpperCase() });
    }

    const status = query.status ?? 'active';
    if (status !== 'all') {
      qb.andWhere('l.listingStatus = :status', { status });
    }

    // Hard gate: active results only include rows from the latest live Trading
    // sync on an active eBay connection — never more than SellerList/ActiveList.
    // "Active" in this API always means buyable: quantityAvailable > 0.
    // Zero-qty live offers are stored as listingStatus=out_of_stock — use
    // status=out_of_stock or status=all to read them.
    // NOTE: correlated MAX(last_synced_at) self-heal subqueries timed out on
    // large mirrors; drift is prevented by not letting policy/order sync stamp
    // lastSuccessfulSyncAt (see ebay-policy-sync / ebay-sync).
    if (status === 'active') {
      qb.andWhere("cea.connectionStatus = 'active'");
      qb.andWhere('cea.lastSuccessfulSyncAt IS NOT NULL');
      qb.andWhere('l.lastSyncedAt IS NOT NULL');
      qb.andWhere(
        `l.lastSyncedAt >= cea.lastSuccessfulSyncAt - INTERVAL '${LIVE_SYNC_SKEW_MS / 1000} seconds'`,
      );
      qb.andWhere('l.quantityAvailable > 0');
    }

    if (query.format) {
      qb.andWhere('l.listingFormat = :format', { format: query.format });
    }
    if (query.condition) {
      qb.andWhere('l.condition ILIKE :condition', {
        condition: `%${query.condition}%`,
      });
    }
    if (query.categoryId) {
      qb.andWhere('l.categoryId = :categoryId', {
        categoryId: query.categoryId,
      });
    }
    if (query.priceMin != null) {
      qb.andWhere('l.price >= :priceMin', { priceMin: query.priceMin });
    }
    if (query.priceMax != null) {
      qb.andWhere('l.price <= :priceMax', { priceMax: query.priceMax });
    }
    if (query.quantityMin != null) {
      qb.andWhere('l.quantityAvailable >= :quantityMin', {
        quantityMin: query.quantityMin,
      });
    }
    if (query.quantityMax != null) {
      qb.andWhere('l.quantityAvailable <= :quantityMax', {
        quantityMax: query.quantityMax,
      });
    }
    if (query.soldMin != null) {
      qb.andWhere('l.quantitySold >= :soldMin', { soldMin: query.soldMin });
    }
    if (query.listedFrom) {
      qb.andWhere('l.ebayStartTime >= :listedFrom', {
        listedFrom: query.listedFrom,
      });
    }
    if (query.listedTo) {
      qb.andWhere('l.ebayStartTime <= :listedTo', { listedTo: query.listedTo });
    }
    const updatedAfter = query.updatedAfter ?? query.updateAfter;
    if (updatedAfter) {
      qb.andWhere('l.updatedAt >= :updatedAfter', {
        updatedAfter,
      });
    }
    if (query.lowStock === 'true') {
      qb.andWhere('l.quantityAvailable > 0 AND l.quantityAvailable <= 3');
    }
    if (query.lowStock === 'out') {
      qb.andWhere('l.quantityAvailable <= 0');
    }

    if (query.sku?.trim()) {
      qb.andWhere('l.sku = :exactSku', { exactSku: query.sku.trim() });
    }

    if (query.search?.trim()) {
      const term = `%${query.search.trim()}%`;
      qb.andWhere(
        new Brackets((sub) => {
          sub
            .where('l.title ILIKE :term', { term })
            .orWhere('l.sku ILIKE :term', { term })
            .orWhere('l.ebayItemId ILIKE :term', { term })
            .orWhere('l.categoryName ILIKE :term', { term })
            .orWhere('l.accountDisplayName ILIKE :term', { term })
            .orWhere('l.item_specifics::text ILIKE :term', { term });
        }),
      );
    }

    const sortMap: Record<string, string> = {
      price: 'l.price',
      sales: 'l.quantitySold',
      quantity: 'l.quantityAvailable',
      created: 'l.createdAt',
      updated: 'l.updatedAt',
      title: 'l.title',
      synced: 'l.lastSyncedAt',
      id: 'l.id',
    };
    const sortCol = sortMap[query.sortBy ?? 'updated'] ?? 'l.updatedAt';
    const sortDir = query.sortDir === 'asc' ? 'ASC' : 'DESC';
    qb.orderBy(sortCol, sortDir).addOrderBy('l.id', sortDir);

    return qb;
  }

  /**
   * Resolve which storeSlug string to apply for list filtering.
   * - Explicit storeId → no slug filter (storeId already scopes)
   * - storeSlug=all|* → no slug filter
   * - Explicit storeSlug → that value
   * - Otherwise → default Blackline + Salvage
   */
  private resolveListStoreSlugFilter(
    query: PublishedListingsQueryDto,
  ): string | undefined {
    if (query.storeId) return undefined;
    if (isAllStoresSlugQuery(query.storeSlug)) return undefined;
    if (query.storeSlug?.trim()) return query.storeSlug;
    const defaults = resolveDefaultPublishedListingsStoreSlugs();
    return defaults || undefined;
  }

  /**
   * Resolve ?storeSlug=salvagea,blackline to store UUIDs.
   * Returns null when the filter is absent; [] when no stores match.
   */
  private async resolveStoreSlugIds(
    organizationId: string,
    storeSlug: string | undefined,
  ): Promise<string[] | null> {
    if (isAllStoresSlugQuery(storeSlug)) return null;
    const slugs = parseStoreSlugQuery(storeSlug);
    if (slugs.length === 0) return null;

    const ids = new Set<string>();

    for (const slug of slugs) {
      for (const id of EBAY_STORE_SLUG_ALIASES[slug] ?? []) {
        ids.add(id);
      }
    }

    const stores = await this.storeRepo
      .createQueryBuilder('s')
      .where('s.organization_id = :organizationId', { organizationId })
      .andWhere(
        new Brackets((sub) => {
          sub
            .where(
              `LOWER(COALESCE(s.config->>'storeSlug', '')) IN (:...slugs)`,
              { slugs },
            )
            .orWhere(
              `LOWER(COALESCE(s.store_url, '')) LIKE ANY(ARRAY[:...urlPatterns])`,
              {
                urlPatterns: slugs.map((s) => `%/str/${s}%`),
              },
            );
        }),
      )
      .getMany();

    for (const store of stores) {
      ids.add(store.id);
    }

    if (ids.size === 0) {
      throw new BadRequestException(
        `No stores matched storeSlug="${slugs.join(',')}"`,
      );
    }

    return [...ids];
  }

  async getById(
    id: string,
    organizationId: string,
    user: User,
    includeCatalogData = false,
  ): Promise<PublishedListingApiResponse> {
    let listing = await this.listingRepo.findOne({
      where: { id, organizationId },
    });
    if (!listing) throw new NotFoundException('Published listing not found');
    await this.assertListingAccess(user, listing.storeId);

    listing = await this.maybeEnrichDetailOnDemand(listing);

    const storeSlug = await this.resolveStoreSlugForId(listing.storeId);
    if (!includeCatalogData) {
      return toPublishedListingApiResponse(listing, { storeSlug });
    }

    const catalogProduct = listing.catalogProductId
      ? (
          await this.loadCatalogProducts(
            [listing.catalogProductId],
            organizationId,
          )
        )[0] ?? null
      : null;
    return toPublishedListingApiResponse(listing, {
      storeSlug,
      includeCatalogData: true,
      catalogData: catalogProduct
        ? toPublishedListingCatalogData(catalogProduct)
        : null,
    });
  }

  /**
   * Return the raw entity (no API transform) for enrichment consumers.
   * Same access checks as getById.
   */
  async getByIdRaw(
    id: string,
    organizationId: string,
    user: User,
  ): Promise<EbayPublishedListing> {
    const listing = await this.listingRepo.findOne({
      where: { id, organizationId },
    });
    if (!listing) throw new NotFoundException('Published listing not found');
    await this.assertListingAccess(user, listing.storeId);
    return listing;
  }

  /**
   * Return multiple raw entities for batch enrichment.
   * Same access checks — throws if any listing is missing or inaccessible.
   */
  async getByIdsRaw(
    ids: string[],
    organizationId: string,
    user: User,
  ): Promise<EbayPublishedListing[]> {
    if (ids.length === 0) return [];
    const listings = await this.listingRepo.find({
      where: { id: In(ids), organizationId },
    });
    if (listings.length !== ids.length) {
      const found = new Set(listings.map((l) => l.id));
      const missing = ids.filter((id) => !found.has(id));
      throw new NotFoundException(`Listings not found: ${missing.join(', ')}`);
    }
    for (const listing of listings) {
      await this.assertListingAccess(user, listing.storeId);
    }
    return listings;
  }

  /**
   * When detail is thin, backfill via Browse + optional public-page scrape
   * (no Trading GetItem by default while usage limits are hot).
   * Enable with PUBLISHED_LISTINGS_ON_DEMAND_ENRICH=1.
   */
  private async maybeEnrichDetailOnDemand(
    listing: EbayPublishedListing,
  ): Promise<EbayPublishedListing> {
    const flag = (
      process.env.PUBLISHED_LISTINGS_ON_DEMAND_ENRICH ?? ''
    ).toLowerCase();
    if (flag !== '1' && flag !== 'true' && flag !== 'yes') return listing;
    if (!listing.ebayItemId) return listing;

    const enrichmentInput = {
      storeId: listing.storeId,
      ebayItemId: listing.ebayItemId,
      sku: listing.sku,
      marketplaceId: listing.marketplaceId,
      listingUrl: listing.listingUrl,
      title: listing.title,
      imageUrls: listing.imageUrls ?? [],
      compatibility: listing.compatibility,
      description: listing.description,
      itemSpecifics: listing.itemSpecifics ?? {},
      skipTrading: true,
    };
    if (!this.enrichment.needsEnrichment(enrichmentInput)) return listing;

    try {
      const result = await this.enrichment.enrichListing(enrichmentInput);
      if (result.sources.length === 0) return listing;

      const nextImages = preferRicherImageUrls(
        result.imageUrls,
        listing.imageUrls,
      );
      const imagesImproved =
        nextImages.length > (listing.imageUrls?.length ?? 0);
      const descriptionImproved =
        Boolean(result.description?.trim()) &&
        result.description?.trim() !== listing.description?.trim();
      const titleImproved =
        Boolean(result.title?.trim()) &&
        result.title?.trim() !== listing.title?.trim();
      const listingUrlImproved =
        Boolean(result.listingUrl?.trim()) &&
        result.listingUrl?.trim() !== listing.listingUrl?.trim();
      const specificsImproved =
        Object.keys(result.itemSpecifics ?? {}).length >
        Object.keys(listing.itemSpecifics ?? {}).length;
      const compatImproved =
        result.compatibility != null &&
        Array.isArray(
          (result.compatibility as { compatibleProducts?: unknown })
            .compatibleProducts,
        ) &&
        !(
          listing.compatibility != null &&
          Array.isArray(
            (listing.compatibility as { compatibleProducts?: unknown })
              .compatibleProducts,
          )
        );

      if (
        !imagesImproved &&
        !descriptionImproved &&
        !titleImproved &&
        !listingUrlImproved &&
        !specificsImproved &&
        !compatImproved
      ) {
        return listing;
      }

      listing.imageUrls = nextImages;
      if (result.title?.trim()) listing.title = result.title.trim();
      if (result.listingUrl?.trim())
        listing.listingUrl = result.listingUrl.trim();
      if (result.description?.trim()) listing.description = result.description;
      if (Object.keys(result.itemSpecifics ?? {}).length > 0) {
        listing.itemSpecifics = result.itemSpecifics;
      }
      if (result.compatibility != null) {
        listing.compatibility = result.compatibility;
      }
      if (result.rawGetItem) {
        listing.rawEbayResponse = {
          ...(listing.rawEbayResponse ?? {}),
          pageEnrichment: result.rawGetItem,
          pageEnrichmentSources: result.sources,
        };
      }
      listing.healthFlags = this.health.computeHealthFlags({
        title: listing.title,
        imageUrls: listing.imageUrls,
        itemSpecifics: listing.itemSpecifics ?? {},
        compatibility: listing.compatibility,
        quantityAvailable: listing.quantityAvailable,
        quantitySold: listing.quantitySold,
        performanceMetrics: listing.performanceMetrics ?? {},
        categoryId: listing.categoryId,
        price: listing.price,
        description: listing.description,
        lastSyncedAt: listing.lastSyncedAt,
      });
      await this.listingRepo.save(listing);
    } catch {
      // Detail read must not fail if enrichment is unavailable.
    }
    return listing;
  }

  async getSummary(
    organizationId: string,
    user: User,
    ebayAccountId?: string,
  ): Promise<{
    total: number;
    active: number;
    ended: number;
    outOfStock: number;
    withWarnings: number;
    activeUs: number;
    activeOther: number;
    lastSyncedAt: string | null;
  }> {
    const accessibleStores = await this.storeAccess.getAccessibleStoreIds(user);
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .where('l.organizationId = :organizationId', { organizationId });

    if (!user.storeAccessAll) {
      if (accessibleStores.size === 0) {
        return {
          total: 0,
          active: 0,
          ended: 0,
          outOfStock: 0,
          withWarnings: 0,
          activeUs: 0,
          activeOther: 0,
          lastSyncedAt: null,
        };
      }
      qb.andWhere('l.storeId IN (:...storeIds)', {
        storeIds: [...accessibleStores],
      });
    }
    if (ebayAccountId) {
      qb.andWhere('l.ebayAccountId = :ebayAccountId', { ebayAccountId });
    }

    // One pass over the scoped rows instead of five full counts.
    const counts = await this.cachedRead(
      qb
        .clone()
        .select('COUNT(*)', 'total')
        .addSelect("COUNT(*) FILTER (WHERE l.listing_status = 'active')", 'active')
        .addSelect("COUNT(*) FILTER (WHERE l.listing_status = 'ended')", 'ended')
        .addSelect("COUNT(*) FILTER (WHERE l.listing_status = 'out_of_stock')", 'outOfStock')
        .addSelect('COUNT(*) FILTER (WHERE jsonb_array_length(l.health_flags) > 0)', 'withWarnings')
        .addSelect(
          "COUNT(*) FILTER (WHERE l.listing_status = 'active' AND l.listing_site = 'US')",
          'activeUs',
        )
        .addSelect(
          "COUNT(*) FILTER (WHERE l.listing_status = 'active' AND l.listing_site <> 'US')",
          'activeOther',
        ),
      (aggregate) =>
        aggregate.getRawOne<{ total: string; active: string; ended: string; outOfStock: string; withWarnings: string; activeUs: string; activeOther: string }>(),
    );
    const total = Number(counts?.total) || 0;
    const active = Number(counts?.active) || 0;
    const ended = Number(counts?.ended) || 0;
    const outOfStock = Number(counts?.outOfStock) || 0;
    const withWarnings = Number(counts?.withWarnings) || 0;

    const lastRow = await this.listingRepo
      .createQueryBuilder('l')
      .select('MAX(l.lastSyncedAt)', 'max')
      .where('l.organizationId = :organizationId', { organizationId })
      .getRawOne<{ max: Date | null }>();

    return {
      total,
      active,
      ended,
      outOfStock,
      withWarnings,
      activeUs: Number(counts?.activeUs) || 0,
      activeOther: Number(counts?.activeOther) || 0,
      lastSyncedAt: lastRow?.max?.toISOString() ?? null,
    };
  }

  /**
   * Reader-visible store catalog (no stores.view required).
   * Includes active/ended counts + sync health for marketplace consumers.
   */
  async listStores(
    organizationId: string,
    user: User,
  ): Promise<{ items: PublishedListingStoreSummary[] }> {
    const accessibleStores = await this.storeAccess.getAccessibleStoreIds(user);
    const accounts = await this.accountRepo.find({
      where: { organizationId },
      relations: ['primaryStore'],
    });

    const storeIds = [
      ...new Set(
        accounts
          .map((a) => a.primaryStoreId)
          .filter((id) => user.storeAccessAll || accessibleStores.has(id)),
      ),
    ];

    // Also include stores that have mirror rows but no connected account join.
    const listingStoreRows = await this.listingRepo
      .createQueryBuilder('l')
      .select('DISTINCT l.storeId', 'storeId')
      .where('l.organizationId = :organizationId', { organizationId })
      .getRawMany<{ storeId: string }>();
    for (const row of listingStoreRows) {
      if (user.storeAccessAll || accessibleStores.has(row.storeId)) {
        storeIds.push(row.storeId);
      }
    }
    const uniqueStoreIds = [...new Set(storeIds)];
    if (uniqueStoreIds.length === 0) return { items: [] };

    const stores = await this.storeRepo.find({
      where: { id: In(uniqueStoreIds) },
    });
    const storeById = new Map(stores.map((s) => [s.id, s]));
    const accountByStore = new Map(
      accounts.map((a) => [a.primaryStoreId, a] as const),
    );
    const accountIds = accounts.map((account) => account.id);
    const latestSuccessfulSyncByAccount = new Map<string, Date>();
    if (accountIds.length > 0) {
      const successfulSyncRows = await this.syncLogRepo
        .createQueryBuilder('log')
        .select('log.ebayAccountId', 'ebayAccountId')
        .addSelect(
          'MAX(COALESCE(log.completedAt, log.startedAt))',
          'lastSuccessAt',
        )
        .where('log.organizationId = :organizationId', { organizationId })
        .andWhere('log.ebayAccountId IN (:...accountIds)', { accountIds })
        .andWhere("log.status = 'completed'")
        .andWhere("log.trigger <> 'single'")
        .groupBy('log.ebayAccountId')
        .getRawMany<{ ebayAccountId: string; lastSuccessAt: Date | null }>();
      for (const row of successfulSyncRows) {
        if (row.lastSuccessAt) {
          latestSuccessfulSyncByAccount.set(
            row.ebayAccountId,
            new Date(row.lastSuccessAt),
          );
        }
      }
    }

    const countRows = await this.listingRepo
      .createQueryBuilder('l')
      .select('l.storeId', 'storeId')
      .addSelect(
        `SUM(CASE WHEN l.listingStatus = 'active' AND l.quantityAvailable > 0 THEN 1 ELSE 0 END)`,
        'activeCount',
      )
      .addSelect(
        `SUM(CASE WHEN l.listingStatus = 'ended' THEN 1 ELSE 0 END)`,
        'endedCount',
      )
      .addSelect('MAX(l.lastSyncedAt)', 'lastSyncedAt')
      .where('l.organizationId = :organizationId', { organizationId })
      .andWhere('l.storeId IN (:...storeIds)', { storeIds: uniqueStoreIds })
      .groupBy('l.storeId')
      .getRawMany<{
        storeId: string;
        activeCount: string;
        endedCount: string;
        lastSyncedAt: Date | null;
      }>();
    const countsByStore = new Map(
      countRows.map((r) => [
        r.storeId,
        {
          active: Number(r.activeCount) || 0,
          ended: Number(r.endedCount) || 0,
          lastSyncedAt: r.lastSyncedAt,
        },
      ]),
    );

    const liveActiveByStore = await this.countLiveActiveByStore(
      organizationId,
      uniqueStoreIds,
    );

    const items: PublishedListingStoreSummary[] = [];
    for (const storeId of uniqueStoreIds) {
      const store = storeById.get(storeId);
      if (!store) continue;
      const account = accountByStore.get(storeId);
      const counts = countsByStore.get(storeId) ?? {
        active: 0,
        ended: 0,
        lastSyncedAt: null,
      };
      const liveActive = liveActiveByStore.get(storeId) ?? 0;
      const successfulSyncAt = [
        account?.lastSuccessfulSyncAt ?? null,
        account ? latestSuccessfulSyncByAccount.get(account.id) ?? null : null,
      ]
        .filter((value): value is Date => Boolean(value))
        .sort((a, b) => b.getTime() - a.getTime())[0];
      const syncStatus = this.resolveStoreSyncStatus(
        account,
        liveActive,
        successfulSyncAt,
      );
      items.push({
        storeId,
        storeSlug: this.extractStoreSlug(store),
        name: store.storeName,
        activeListingCount: liveActive,
        endedListingCount: counts.ended,
        lastSyncedAt: (successfulSyncAt ?? counts.lastSyncedAt)?.toISOString() ?? null,
        syncStatus,
        ebayAccountId: account?.id ?? null,
        connectionStatus: account?.connectionStatus ?? null,
      });
    }

    items.sort((a, b) => a.name.localeCompare(b.name));
    return { items };
  }

  async getSyncStatus(
    organizationId: string,
    user: User,
  ): Promise<PublishedListingsSyncStatusResponse> {
    const { items: stores } = await this.listStores(organizationId, user);
    const storeIds = stores.map((s) => s.storeId);
    const accountIds = stores
      .map((s) => s.ebayAccountId)
      .filter((id): id is string => Boolean(id));

    const latestFailByAccount = new Map<
      string,
      { at: Date; error: string | null }
    >();
    if (accountIds.length > 0) {
      const failLogs = await this.syncLogRepo
        .createQueryBuilder('log')
        .where('log.organizationId = :organizationId', { organizationId })
        .andWhere('log.ebayAccountId IN (:...accountIds)', { accountIds })
        .andWhere("log.status = 'failed'")
        .orderBy('log.startedAt', 'DESC')
        .getMany();
      for (const log of failLogs) {
        if (latestFailByAccount.has(log.ebayAccountId)) continue;
        const firstError = Array.isArray(log.errors) ? log.errors[0] : null;
        const message =
          firstError &&
          typeof firstError === 'object' &&
          'message' in firstError
            ? String((firstError as { message?: unknown }).message ?? '')
            : null;
        latestFailByAccount.set(log.ebayAccountId, {
          at: log.completedAt ?? log.startedAt,
          error: message || 'Published listings sync failed',
        });
      }
    }

    let globalActiveCount = 0;
    const enrichedStores = stores.map((store) => {
      globalActiveCount += store.activeListingCount;
      const fail = store.ebayAccountId
        ? latestFailByAccount.get(store.ebayAccountId)
        : undefined;
      const lastSuccessMs = store.lastSyncedAt
        ? new Date(store.lastSyncedAt).getTime()
        : 0;
      const failedRecently =
        Boolean(fail) && (!lastSuccessMs || fail!.at.getTime() > lastSuccessMs);
      const syncStatus = failedRecently ? 'failed' : store.syncStatus;
      const healthFlags: string[] = [];
      if (syncStatus === 'failed') healthFlags.push('store_sync_failed');
      if (syncStatus === 'stale') healthFlags.push('sync_stale');
      if (store.activeListingCount === 0)
        healthFlags.push('empty_active_mirror');

      return {
        storeId: store.storeId,
        storeSlug: store.storeSlug,
        name: store.name,
        activeCount: store.activeListingCount,
        endedCount: store.endedListingCount,
        lastSuccessAt: store.lastSyncedAt,
        lastErrorAt: fail?.at.toISOString() ?? null,
        lastError: fail?.error ?? null,
        syncStatus,
        healthFlags,
      };
    });

    return {
      organizationId,
      globalActiveCount,
      stores: enrichedStores,
      generatedAt: new Date().toISOString(),
    };
  }

  private async countLiveActiveByStore(
    organizationId: string,
    storeIds: string[],
  ): Promise<Map<string, number>> {
    if (storeIds.length === 0) return new Map();
    const rows = await this.listingRepo
      .createQueryBuilder('l')
      .innerJoin(ConnectedEbayAccount, 'cea', 'cea.id = l.ebayAccountId')
      .select('l.storeId', 'storeId')
      .addSelect('COUNT(*)', 'cnt')
      .where('l.organizationId = :organizationId', { organizationId })
      .andWhere('l.storeId IN (:...storeIds)', { storeIds })
      .andWhere("l.listingStatus = 'active'")
      .andWhere('l.quantityAvailable > 0')
      .andWhere("cea.connectionStatus = 'active'")
      .andWhere('cea.lastSuccessfulSyncAt IS NOT NULL')
      .andWhere('l.lastSyncedAt IS NOT NULL')
      .andWhere(
        `l.lastSyncedAt >= cea.lastSuccessfulSyncAt - INTERVAL '${LIVE_SYNC_SKEW_MS / 1000} seconds'`,
      )
      .groupBy('l.storeId')
      .getRawMany<{ storeId: string; cnt: string }>();
    return new Map(rows.map((r) => [r.storeId, Number(r.cnt) || 0]));
  }

  private resolveStoreSyncStatus(
    account: ConnectedEbayAccount | undefined,
    liveActive: number,
    successfulSyncAt: Date | null | undefined = account?.lastSuccessfulSyncAt,
  ): PublishedListingStoreSummary['syncStatus'] {
    if (!account) return 'never_synced';
    if (account.connectionStatus !== 'active') return 'inactive';
    if (!successfulSyncAt) return 'never_synced';
    const age = Date.now() - successfulSyncAt.getTime();
    if (age > STORE_SYNC_STALE_MS) return 'stale';
    // Active connection with a recent watermark but zero live rows is still
    // "ok" at the sync layer — empty inventory is surfaced via activeListingCount.
    void liveActive;
    return 'ok';
  }

  private extractStoreSlug(store: Store): string | null {
    const fromConfig =
      typeof store.config?.storeSlug === 'string'
        ? store.config.storeSlug.trim().toLowerCase()
        : '';
    if (fromConfig) return fromConfig;
    const url = store.storeUrl ?? '';
    const match = url.match(/ebay\.com\/str\/([a-z0-9_-]+)/i);
    if (match?.[1]) return match[1].toLowerCase();
    for (const preferred of [
      'salvagea',
      'blacklineusedautoparts',
      'blackline',
      'salvage',
    ]) {
      if (EBAY_STORE_SLUG_ALIASES[preferred]?.includes(store.id)) {
        return preferred;
      }
    }
    for (const [slug, ids] of Object.entries(EBAY_STORE_SLUG_ALIASES)) {
      if (ids.includes(store.id)) return slug;
    }
    return null;
  }

  private async resolveStoreSlugForId(storeId: string): Promise<string | null> {
    const store = await this.storeRepo.findOne({ where: { id: storeId } });
    return store ? this.extractStoreSlug(store) : null;
  }

  private async assertListingAccess(
    user: User,
    storeId: string,
  ): Promise<void> {
    if (user.storeAccessAll) return;
    const stores = await this.storeAccess.getAccessibleStoreIds(user);
    if (!stores.has(storeId)) {
      throw new ForbiddenException('No access to this store listing');
    }
  }

  private async loadCatalogProducts(
    ids: string[],
    organizationId: string,
  ): Promise<CatalogProduct[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    return this.catalogProductRepo
      .createQueryBuilder('product')
      .select([
        'product.id',
        'product.organizationId',
        'product.sku',
        'product.mpn',
        'product.mpnNormalized',
        'product.upc',
        'product.ean',
        'product.epid',
        'product.title',
        'product.brand',
        'product.partType',
        'product.placement',
        'product.material',
        'product.features',
        'product.countryOfOrigin',
        'product.oemPartNumber',
        'product.weight',
        'product.categoryId',
        'product.categoryName',
        'product.verticalAttributes',
        'product.fitmentData',
        'product.fitmentRows',
      ])
      .where('product.id IN (:...ids)', { ids: uniqueIds })
      .andWhere(
        '(product.organizationId = :organizationId OR product.organizationId IS NULL)',
        { organizationId },
      )
      .getMany();
  }
}
