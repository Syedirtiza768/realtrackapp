import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DataSource, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { QueryFailedError } from 'typeorm';
import * as XLSX from 'xlsx';
import { BulkUpdateDto } from './dto/bulk-update.dto';
import { BulkProfilesDto } from './dto/bulk-profiles.dto';
import { CreateListingDto } from './dto/create-listing.dto';
import { ListingsQueryDto } from './dto/listings-query.dto';
import { PatchStatusDto } from './dto/patch-status.dto';
import { studioDayFilter } from './utils/studio-day-filter.js';
import { SearchQueryDto } from './dto/search-query.dto';
import { UpdateListingDto } from './dto/update-listing.dto';
import { ListingRecord, ListingOrigin } from './listing-record.entity';
import { mergeIntoActiveListings } from './listing-sku.util.js';
import { ListingRevision } from './listing-revision.entity';
import { extractMakeModelFromTitle } from './utils/extract-make-model-from-title.js';
import {
  fromBasePrice,
  isPrimaryMarketplace,
  toBasePrice,
} from './utils/marketplace-price.js';
import type { SaveProductDto } from './dto/save-product.dto.js';
import type { ReviewMarksDto, ReviewSaveDto } from './dto/review.dto.js';

import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { ListingActionLog } from '../integrations/ebay/entities/listing-action-log.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import {
  findUnsentChanges,
  type LiveListingRow,
  type UnsentChange,
} from './unsent-changes.util.js';
import { User } from '../auth/entities/user.entity.js';
import { TeamsService } from '../teams/teams.service.js';
import { listingVerticalFilter } from './utils/listing-vertical-filter.js';
import { adjustedPrice, currentPrice, priceColumns } from './utils/bulk-price.js';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';

/**
 * Maps each Excel header text (normalized to lowercase) to the
 * corresponding entity property name.  The first column header varies
 * between files (contains Action(SiteID=…)), so we match it with a
 * startsWith check separately.
 */
const HEADER_TO_PROPERTY: Record<string, keyof ListingRecord> = {
  'custom label (sku)': 'customLabelSku',
  'category id': 'categoryId',
  'category name': 'categoryName',
  title: 'title',
  relationship: 'relationship',
  'relationship details': 'relationshipDetails',
  'schedule time': 'scheduleTime',
  'p:upc': 'pUpc',
  'p:epid': 'pEpid',
  'start price': 'startPrice',
  quantity: 'quantity',
  'item photo url': 'itemPhotoUrl',
  'condition id': 'conditionId',
  description: 'description',
  format: 'format',
  duration: 'duration',
  'buy it now price': 'buyItNowPrice',
  'best offer enabled': 'bestOfferEnabled',
  'best offer auto accept price': 'bestOfferAutoAcceptPrice',
  'minimum best offer price': 'minimumBestOfferPrice',
  'immediate pay required': 'immediatePayRequired',
  location: 'location',
  'shipping service 1 option': 'shippingService1Option',
  'shipping service 1 cost': 'shippingService1Cost',
  'shipping service 1 priority': 'shippingService1Priority',
  'shipping service 2 option': 'shippingService2Option',
  'shipping service 2 cost': 'shippingService2Cost',
  'shipping service 2 priority': 'shippingService2Priority',
  'max dispatch time': 'maxDispatchTime',
  'returns accepted option': 'returnsAcceptedOption',
  'returns within option': 'returnsWithinOption',
  'refund option': 'refundOption',
  'return shipping cost paid by': 'returnShippingCostPaidBy',
  'shipping profile name': 'shippingProfileName',
  'return profile name': 'returnProfileName',
  'payment profile name': 'paymentProfileName',
  productcompliancepolicyid: 'productCompliancePolicyId',
  'regional productcompliancepolicies': 'regionalProductCompliancePolicies',
  'c:brand': 'cBrand',
  'c:type': 'cType',
  'c:item height': 'cItemHeight',
  'c:item length': 'cItemLength',
  'c:item width': 'cItemWidth',
  'c:item diameter': 'cItemDiameter',
  'c:features': 'cFeatures',
  'c:manufacturer part number': 'cManufacturerPartNumber',
  'c:oe/oem part number': 'cOeOemPartNumber',
  'c:operating mode': 'cOperatingMode',
  'c:fuel type': 'cFuelType',
  'c:drive type': 'cDriveType',
  'product safety pictograms': 'productSafetyPictograms',
  'product safety statements': 'productSafetyStatements',
  'product safety component': 'productSafetyComponent',
  'regulatory document ids': 'regulatoryDocumentIds',
  'manufacturer name': 'manufacturerName',
  'manufacturer addressline1': 'manufacturerAddressLine1',
  'manufacturer addressline2': 'manufacturerAddressLine2',
  'manufacturer city': 'manufacturerCity',
  'manufacturer country': 'manufacturerCountry',
  'manufacturer postalcode': 'manufacturerPostalCode',
  'manufacturer stateorprovince': 'manufacturerStateOrProvince',
  'manufacturer phone': 'manufacturerPhone',
  'manufacturer email': 'manufacturerEmail',
  'manufacturer contacturl': 'manufacturerContactUrl',
  'responsible person 1': 'responsiblePerson1',
  'responsible person 1 type': 'responsiblePerson1Type',
  'responsible person 1 addressline1': 'responsiblePerson1AddressLine1',
  'responsible person 1 addressline2': 'responsiblePerson1AddressLine2',
  'responsible person 1 city': 'responsiblePerson1City',
  'responsible person 1 country': 'responsiblePerson1Country',
  'responsible person 1 postalcode': 'responsiblePerson1PostalCode',
  'responsible person 1 stateorprovince': 'responsiblePerson1StateOrProvince',
  'responsible person 1 phone': 'responsiblePerson1Phone',
  'responsible person 1 email': 'responsiblePerson1Email',
  'responsible person 1 contacturl': 'responsiblePerson1ContactUrl',
};

/** All entity columns that can be upserted (excludes PK + metadata) */
const UPSERT_COLUMNS: (keyof ListingRecord)[] = [
  'action',
  'customLabelSku',
  'categoryId',
  'categoryName',
  'title',
  'relationship',
  'relationshipDetails',
  'scheduleTime',
  'pUpc',
  'pEpid',
  'startPrice',
  'quantity',
  'itemPhotoUrl',
  'conditionId',
  'description',
  'format',
  'duration',
  'buyItNowPrice',
  'bestOfferEnabled',
  'bestOfferAutoAcceptPrice',
  'minimumBestOfferPrice',
  'immediatePayRequired',
  'location',
  'shippingService1Option',
  'shippingService1Cost',
  'shippingService1Priority',
  'shippingService2Option',
  'shippingService2Cost',
  'shippingService2Priority',
  'maxDispatchTime',
  'returnsAcceptedOption',
  'returnsWithinOption',
  'refundOption',
  'returnShippingCostPaidBy',
  'shippingProfileName',
  'returnProfileName',
  'paymentProfileName',
  'productCompliancePolicyId',
  'regionalProductCompliancePolicies',
  'cBrand',
  'cType',
  'cItemHeight',
  'cItemLength',
  'cItemWidth',
  'cItemDiameter',
  'cFeatures',
  'cManufacturerPartNumber',
  'cOeOemPartNumber',
  'cOperatingMode',
  'cFuelType',
  'cDriveType',
  'productSafetyPictograms',
  'productSafetyStatements',
  'productSafetyComponent',
  'regulatoryDocumentIds',
  'manufacturerName',
  'manufacturerAddressLine1',
  'manufacturerAddressLine2',
  'manufacturerCity',
  'manufacturerCountry',
  'manufacturerPostalCode',
  'manufacturerStateOrProvince',
  'manufacturerPhone',
  'manufacturerEmail',
  'manufacturerContactUrl',
  'responsiblePerson1',
  'responsiblePerson1Type',
  'responsiblePerson1AddressLine1',
  'responsiblePerson1AddressLine2',
  'responsiblePerson1City',
  'responsiblePerson1Country',
  'responsiblePerson1PostalCode',
  'responsiblePerson1StateOrProvince',
  'responsiblePerson1Phone',
  'responsiblePerson1Email',
  'responsiblePerson1ContactUrl',
  'sourceFilePath',
  'extractedMake',
  'extractedModel',
];

type ImportSummary = {
  scannedFiles: number;
  importedRows: number;
  skippedRows: number;
  uniqueSkus: number;
  filesWithHeader: number;
};

/** Shared product fields: product master column name → listing_records column. */
const IDENTITY_TO_LISTING_COLUMN: Record<string, string> = {
  brand: 'cBrand',
  mpn: 'cManufacturerPartNumber',
  oemPartNumber: 'cOeOemPartNumber',
  partType: 'cType',
  placement: 'cPlacement',
  material: 'cMaterial',
  features: 'cFeatures',
  countryOfOrigin: 'countryOfOrigin',
};
const SHARED_IDENTITY_FIELDS = Object.keys(IDENTITY_TO_LISTING_COLUMN) as Array<
  keyof typeof IDENTITY_TO_LISTING_COLUMN
>;

@Injectable()
export class ListingsService {
  private readonly logger = new Logger(ListingsService.name);

  constructor(
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    @InjectRepository(ListingRevision)
    private readonly revisionRepo: Repository<ListingRevision>,
    @InjectRepository(CatalogProduct)
    private readonly catalogProductRepo: Repository<CatalogProduct>,
    @InjectRepository(ListingActionLog)
    private readonly actionLogRepo: Repository<ListingActionLog>,
    private readonly dataSource: DataSource,
    private readonly rbac: RbacService,
    private readonly storeAccess: StoreAccessService,
    private readonly teamsService: TeamsService,
    private readonly automotiveScope: AutomotiveAccessScopeService,
  ) {}

  /* ── Query methods ──────────────────────────────────────── */

  async findAll(query: ListingsQueryDto, user?: User) {
    const limit = Math.min(Number(query.limit ?? 60), 200);
    const offset = Number(query.offset ?? 0);

    const qb = this.listingRepo
      .createQueryBuilder('r')
      .select([
        'r.id',
        'r.customLabelSku',
        'r.title',
        'r.cBrand',
        'r.cType',
        'r.categoryId',
        'r.categoryName',
        'r.startPrice',
        'r.quantity',
        'r.conditionId',
        'r.itemPhotoUrl',
        'r.cManufacturerPartNumber',
        'r.cOeOemPartNumber',
        'r.location',
        'r.format',
        'r.sourceFileName',
        'r.importedAt',
        'r.description',
      ])
      .orderBy('r.importedAt', 'DESC')
      .addOrderBy('r.id', 'ASC')
      .offset(offset)
      .limit(limit);

    // ── Store-level access filter ──
    const storeFilter = await this.buildStoreFilter(user);
    if (storeFilter) {
      qb.andWhere(storeFilter.sql, storeFilter.params);
    }

    if (query.search?.trim()) {
      qb.andWhere(
        '(r.customLabelSku ILIKE :q OR r.title ILIKE :q OR r.cBrand ILIKE :q OR r.cManufacturerPartNumber ILIKE :q OR r.cOeOemPartNumber ILIKE :q)',
        { q: `%${query.search.trim()}%` },
      );
    }

    if (query.sku?.trim()) {
      qb.andWhere('r.customLabelSku ILIKE :sku', {
        sku: `%${query.sku.trim()}%`,
      });
    }

    if (query.categoryId?.trim()) {
      qb.andWhere('r.categoryId = :catId', { catId: query.categoryId.trim() });
    }

    if (query.categoryName?.trim()) {
      qb.andWhere('r.categoryName ILIKE :catName', {
        catName: `%${query.categoryName.trim()}%`,
      });
    }

    if (query.brand?.trim()) {
      qb.andWhere('r.cBrand ILIKE :brand', {
        brand: `%${query.brand.trim()}%`,
      });
    }

    if (query.cType?.trim()) {
      qb.andWhere('r.cType ILIKE :cType', {
        cType: `%${query.cType.trim()}%`,
      });
    }

    if (query.conditionId?.trim()) {
      qb.andWhere('r.conditionId = :cond', {
        cond: query.conditionId.trim(),
      });
    }

    if (query.sourceFile?.trim()) {
      qb.andWhere('r.sourceFileName = :srcFile', {
        srcFile: query.sourceFile.trim(),
      });
    }

    if (query.hasImage === '1') {
      qb.andWhere("r.itemPhotoUrl IS NOT NULL AND r.itemPhotoUrl != ''");
    }

    const [items, total] = await qb.getManyAndCount();
    return { total, limit, offset, items };
  }

  async findOne(id: string, user?: User) {
    const record = await this.findAccessibleListing(id, user);
    if (!record) {
      throw new NotFoundException(`Listing ${id} not found`);
    }

    let catalogProduct: CatalogProduct | null = null;
    if (record.customLabelSku) {
      const productQb = this.catalogProductRepo
        .createQueryBuilder('p')
        .where('p.sku = :sku', { sku: record.customLabelSku });
      const productScope = await this.automotiveScope.buildFilter(user, 'p');
      if (productScope)
        productQb.andWhere(productScope.sql, productScope.params);
      catalogProduct = await productQb.getOne();
    }
    return { listing: record, catalogProduct };
  }

  /**
   * Live eBay listings that have not received a later hand edit of this
   * version: edited after the last publish, and title or price still differ.
   * Saving does not send anything to eBay; this is what tells the user.
   */
  async unsentChanges(
    id: string,
    user: User,
  ): Promise<{ changes: UnsentChange[] }> {
    const record = await this.findAccessibleListing(id, user);
    if (!record) {
      throw new NotFoundException(`Listing ${id} not found`);
    }
    const storeIds = [...(await this.storeAccess.getAccessibleStoreIds(user))];
    if (!record.customLabelSku || !storeIds.length) return { changes: [] };

    const rows: LiveListingRow[] = await this.dataSource.query(
      `SELECT s.id AS "storeId", s.store_name AS "storeName",
              c.marketplace_id AS "marketplaceId", p.ebay_item_id AS "itemId",
              p.title AS "title", p.price::text AS "price"
         FROM catalog_products cp
         JOIN ebay_listing_channels c
           ON c.catalog_product_id = cp.id AND c.listing_status = 'published'
         JOIN connected_ebay_accounts a ON a.id = c.ebay_account_id
         JOIN stores s ON s.id = a.primary_store_id
         JOIN ebay_published_listings p
           ON p.ebay_account_id = c.ebay_account_id
          AND p.ebay_item_id = c.listing_id
          AND p.listing_status = 'active'
        WHERE cp.sku = $1
          AND cp.organization_id IS NOT DISTINCT FROM $2
          AND s.id = ANY($3::uuid[])
          AND EXISTS (
                SELECT 1 FROM listing_revisions r
                 WHERE r."listingId" = $4
                   AND r."changeReason" = 'manual_edit'
                   AND r."createdAt" > COALESCE(c.last_revised_at, c.published_at))
        ORDER BY s.store_name`,
      [record.customLabelSku, record.organizationId ?? null, storeIds, record.id],
    );
    return {
      changes: findUnsentChanges(
        {
          title: record.title,
          price: record.startPrice,
          marketplace: record.marketplace,
        },
        rows,
      ),
    };
  }

  /* ── CRUD operations (Module 1) ─────────────────────────── */

  async create(dto: CreateListingDto, user: User) {
    const organizationId =
      await this.automotiveScope.resolveWriteOrganizationId(user);
    return this.createScoped(dto, organizationId, user.id);
  }

  async createForOrganization(
    dto: CreateListingDto,
    organizationId?: string | null,
    changedBy?: string | null,
  ) {
    return this.createScoped(
      dto,
      this.automotiveScope.resolveSystemWriteOrganizationId(organizationId),
      changedBy ?? null,
    );
  }

  private async createScoped(
    dto: CreateListingDto,
    organizationId: string,
    changedBy: string | null,
  ) {
    try {
      return await this.createInTransaction(dto, organizationId, changedBy);
    } catch (err) {
      if (this.isSkuUniqueViolation(err) && dto.customLabelSku?.trim()) {
        return this.createInTransaction(dto, organizationId, changedBy);
      }
      throw err;
    }
  }

  private isSkuUniqueViolation(err: unknown): boolean {
    return (
      err instanceof QueryFailedError &&
      (err as QueryFailedError & { driverError?: { code?: string } })
        .driverError?.code === '23505'
    );
  }

  private async createInTransaction(
    dto: CreateListingDto,
    organizationId: string,
    changedBy: string | null,
  ) {
    return this.dataSource.transaction(async (em) => {
      const listing = em.create(ListingRecord, {
        ...dto,
        status: dto.status ?? 'draft',
        sourceFileName: 'manual',
        sourceFilePath: 'manual',
        origin: ListingOrigin.ADD_PART,
        sheetName: 'manual',
        sourceRowNumber: 0,
        organizationId,
        vertical: 'automotive',
        updatedBy: changedBy,
      } as Partial<ListingRecord>);

      const sku = dto.customLabelSku?.trim();
      let existing: ListingRecord | null = null;

      if (sku) {
        existing = await em
          .createQueryBuilder(ListingRecord, 'l')
          .setLock('pessimistic_write')
          .where('l.customLabelSku = :sku', { sku })
          .andWhere('l.organizationId = :organizationId', { organizationId })
          .andWhere('l.vertical = :vertical', { vertical: 'automotive' })
          .andWhere('l.deletedAt IS NULL')
          .getOne();
      }

      if (existing) {
        const oldStatus = existing.status;
        const changes: Partial<CreateListingDto> = { ...dto };
        delete changes.status;
        Object.assign(existing, changes);
        if (dto.status) {
          existing.status = dto.status;
        }

        const savedExisting = await em.save(ListingRecord, existing);

        const revision = em.create(ListingRevision, {
          listingId: savedExisting.id,
          version: savedExisting.version,
          statusBefore: oldStatus,
          statusAfter: savedExisting.status ?? oldStatus ?? 'draft',
          snapshot: { ...savedExisting } as unknown as Record<string, unknown>,
          changeReason: 'update_via_create',
          changedBy,
        });
        await em.save(ListingRevision, revision);

        return { listing: savedExisting, revision, updated: true };
      }

      const maxRow = await em
        .createQueryBuilder(ListingRecord, 'r')
        .select('MAX(r.sourceRowNumber)', 'max')
        .where('r.sourceFileName = :src', { src: 'manual' })
        .andWhere('r.organizationId = :organizationId', { organizationId })
        .andWhere('r.vertical = :vertical', { vertical: 'automotive' })
        .withDeleted()
        .getRawOne<{ max: string | null }>();
      const nextRow = (Number(maxRow?.max) || 0) + 1;

      listing.sourceRowNumber = nextRow;
      const saved = await em.save(ListingRecord, listing);

      const revision = em.create(ListingRevision, {
        listingId: saved.id,
        version: saved.version,
        statusBefore: null,
        statusAfter: saved.status ?? 'draft',
        snapshot: { ...saved } as unknown as Record<string, unknown>,
        changeReason: 'create',
        changedBy,
      });
      await em.save(ListingRevision, revision);

      return { listing: saved, revision };
    });
  }

  async update(id: string, dto: UpdateListingDto, user?: User) {
    return this.dataSource.transaction((em) =>
      this.applyUpdate(em, id, dto, user),
    );
  }

  /**
   * The body of `update()`: scope, version check, revise / price-override
   * permissions, SKU rename, shared price/qty sync, revision and audit log.
   * Runs inside the caller's transaction.
   */
  private async applyUpdate(
    em: EntityManager,
    id: string,
    dto: UpdateListingDto,
    user?: User,
  ) {
    {
      const listing = await this.findAccessibleListing(id, user, em);
      if (!listing) throw new NotFoundException(`Listing ${id} not found`);

      if (listing.version !== dto.version) {
        throw new ConflictException({
          message:
            'This listing changed while you were editing. Please save again.',
          currentVersion: listing.version,
          yourVersion: dto.version,
        });
      }

      // ── Role-based checks (skip for system-internal calls) ──
      if (user) {
        const userPerms = await this.rbac.getPermissionKeysForUser(user.id);
        const canRevise = userPerms.has('listings.revise');
        const canPriceOverride = userPerms.has('listings.price_override');

        if (listing.status === 'published' && !canRevise) {
          throw new ForbiddenException(
            'You do not have permission to revise published listings.',
          );
        }

        // Price change on a published listing requires price_override
        const priceFields = [
          'startPrice',
          'buyItNowPrice',
          'bestOfferAutoAcceptPrice',
          'minimumBestOfferPrice',
        ] as const;
        const hasPriceChange = priceFields.some(
          (f) => (dto as unknown as Record<string, unknown>)[f] !== undefined,
        );
        if (
          listing.status === 'published' &&
          hasPriceChange &&
          !canPriceOverride
        ) {
          throw new ForbiddenException(
            'Changing price on a live listing requires manager approval.',
          );
        }
      }

      const oldStatus = listing.status;
      const beforeSnapshot = { ...listing } as Record<string, unknown>;
      const oldSku = listing.customLabelSku?.trim() || null;
      const { version: _v, ...rawChanges } = dto;
      // Strip undefined values so optional DTO fields don't overwrite
      // existing entity values (e.g. status becoming undefined).
      const changes: Record<string, unknown> = Object.fromEntries(
        Object.entries(rawChanges).filter(([, v]) => v !== undefined),
      );
      if (
        changes.customLabelSku !== undefined &&
        typeof changes.customLabelSku === 'string'
      ) {
        const trimmed = changes.customLabelSku.trim();
        changes.customLabelSku = trimmed.length > 0 ? trimmed : null;
      }

      await this.assertSkuRenameAllowed(em, listing, oldSku, changes);

      Object.assign(listing, changes);
      // Keep numeric mirrors in lockstep in-memory (DB trigger also syncs on
      // write). Needed so revision snapshots and same-request reads are correct.
      this.applyDerivedNumericFields(listing, changes);
      if (user) listing.updatedBy = user.id;

      const saved = await em.save(ListingRecord, listing);

      // SKU rename must keep catalog_products + marketplace siblings aligned.
      await this.syncSkuRenameToCatalogAndSiblings(em, saved, oldSku, changes);

      // Catalog detail edits one listing row; workbench/publish often read
      // catalog_products.price or US/AU/DE siblings. Propagate shared price/qty.
      await this.syncSharedPriceQuantityToCatalogAndSiblings(
        em,
        saved,
        changes,
      );

      const afterSnapshot = { ...saved } as Record<string, unknown>;

      const existingRevision = await em.findOne(ListingRevision, {
        where: { listingId: id, version: saved.version },
      });
      let revision = existingRevision;
      if (!revision) {
        revision = em.create(ListingRevision, {
          listingId: id,
          version: saved.version,
          statusBefore: oldStatus,
          statusAfter: saved.status ?? oldStatus ?? 'draft',
          snapshot: afterSnapshot,
          changeReason: 'manual_edit',
          changedBy: user?.id ?? null,
        });
        await em.save(ListingRevision, revision);
      }

      // ── Audit log entry (user-initiated only, requires org) ──
      if (user && saved.organizationId) {
        const diff = this.computeDiff(beforeSnapshot, afterSnapshot);
        if (Object.keys(diff).length > 0) {
          const actionLog = this.actionLogRepo.create({
            organizationId: saved.organizationId,
            userId: user.id,
            action: 'listing.updated',
            beforeSnapshot: beforeSnapshot,
            afterSnapshot: afterSnapshot,
            result: 'success',
          });
          await this.actionLogRepo.save(actionLog);
        }
      }

      return { listing: saved, revision };
    }
  }

  /* ── One save for the detail panel and editor (Phase 3 slice 3c) ── */

  /**
   * Saves one listing and the product it belongs to, applying the field
   * ownership rules from the slice 3 design
   * (docs/audits/2026-12-19-phase3-slice3-design.md, owner decisions
   * 2026-12-19):
   * - `listing` fields (title, description, condition, location, SKU,
   *   policies) belong to this marketplace version only. When this is the
   *   primary version (US or no marketplace), title, description and policies
   *   also update the product master (`catalog_products`), which the PIM
   *   and Seller Hub export read.
   * - `product` fields (brand, MPN, OEM, part type, placement, material,
   *   features, country) are shared: product master + every version of the SKU.
   *   They need `catalog.update` as well as `listings.update`.
   * - `product.startPrice` / `product.quantity` are typed in this listing's
   *   currency and shared by every version (converted per marketplace).
   *
   * Everything happens in one transaction with update()'s guards (scope,
   * version 409, revise / price-override permissions, revision, audit log).
   */
  async saveProduct(id: string, dto: SaveProductDto, user: User) {
    const listingFields = dto.listing ?? {};
    const product = (dto.product ?? {}) as Record<string, string | undefined>;
    const identity: Record<string, string> = {};
    for (const key of SHARED_IDENTITY_FIELDS) {
      const value = product[key];
      if (value !== undefined) identity[key] = value;
    }

    if (Object.keys(identity).length > 0) {
      const perms = await this.rbac.getPermissionKeysForUser(user.id);
      if (!perms.has('catalog.update')) {
        throw new ForbiddenException(
          'Brand, part numbers, part type and other shared product details need catalogue edit rights (catalog.update).',
        );
      }
    }

    const rowChanges: Record<string, unknown> = { ...listingFields };
    if (product.startPrice !== undefined) rowChanges.startPrice = product.startPrice;
    if (product.quantity !== undefined) rowChanges.quantity = product.quantity;
    for (const [key, column] of Object.entries(IDENTITY_TO_LISTING_COLUMN)) {
      if (identity[key] !== undefined) rowChanges[column] = identity[key];
    }

    return this.dataSource.transaction(async (em) => {
      const result = await this.applyUpdate(
        em,
        id,
        { ...(rowChanges as Partial<UpdateListingDto>), version: dto.version },
        user,
      );
      const saved = result.listing;
      const sku = saved.customLabelSku?.trim();
      if (!sku) return result;
      const scope = {
        organizationId: saved.organizationId ?? IsNull(),
        vertical: saved.vertical ?? IsNull(),
      };

      // Shared identity fields: product master + every other version.
      if (Object.keys(identity).length > 0) {
        const productPatch: Record<string, unknown> = {};
        const siblingPatch: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(identity)) {
          productPatch[key] = value;
          siblingPatch[IDENTITY_TO_LISTING_COLUMN[key]] = value;
        }
        if (identity.brand !== undefined) {
          productPatch.brandNormalized = identity.brand
            ? identity.brand.toLowerCase().trim()
            : null;
        }
        if (identity.mpn !== undefined) {
          productPatch.mpnNormalized = identity.mpn
            ? identity.mpn.toLowerCase().replace(/[\s-]/g, '')
            : null;
        }
        await em.update(CatalogProduct, { sku, ...scope }, productPatch);
        await em.update(
          ListingRecord,
          { customLabelSku: sku, ...scope, id: Not(saved.id) },
          siblingPatch,
        );
      }

      // The primary version's own text and policies are the product master's.
      // A SKU with no US / no-marketplace version is mastered by the version
      // being edited.
      const isPrimary =
        isPrimaryMarketplace(saved.marketplace) ||
        !(await em.exists(ListingRecord, {
          where: [
            { customLabelSku: sku, ...scope, marketplace: IsNull() },
            { customLabelSku: sku, ...scope, marketplace: 'US' },
          ],
        }));
      if (isPrimary) {
        const masterPatch: Record<string, unknown> = {};
        if (listingFields.title !== undefined) masterPatch.title = saved.title;
        if (listingFields.description !== undefined)
          masterPatch.description = saved.description;
        if (listingFields.shippingProfileName !== undefined)
          masterPatch.shippingProfile = saved.shippingProfileName || null;
        if (listingFields.returnProfileName !== undefined)
          masterPatch.returnProfile = saved.returnProfileName || null;
        if (listingFields.paymentProfileName !== undefined)
          masterPatch.paymentProfile = saved.paymentProfileName || null;
        if (listingFields.categoryId !== undefined)
          masterPatch.categoryId = saved.categoryId || null;
        if (Object.keys(masterPatch).length > 0) {
          await em.update(CatalogProduct, { sku, ...scope }, masterPatch);
        }
      }

      return result;
    });
  }

  /**
   * Many saveProduct calls in one request, for the review list's bulk changes.
   * Each part saves or fails on its own, with the same guards as a single save.
   */
  async saveProducts(dto: ReviewSaveDto, user: User) {
    const results: Array<{
      id: string;
      ok: boolean;
      version?: number;
      error?: string;
      conflict?: boolean;
    }> = [];
    for (const { id, ...edit } of dto.edits) {
      try {
        const { listing } = await this.saveProduct(id, edit, user);
        results.push({ id, ok: true, version: listing.version });
      } catch (err) {
        results.push({
          id,
          ok: false,
          error: err instanceof Error ? err.message : 'Unknown error',
          ...(err instanceof ConflictException ? { conflict: true } : {}),
        });
      }
    }
    return { results };
  }

  /** Marks parts reviewed or needing follow-up; `null` clears the mark. */
  async setReviewMarks(dto: ReviewMarksDto, user: User) {
    const ids = (await this.findAccessibleListings(dto.ids, user)).map(
      (l) => l.id,
    );
    if (ids.length === 0) return { updated: 0 };
    if (dto.status === null) {
      await this.listingRepo.query(
        'DELETE FROM listing_reviews WHERE listing_id = ANY($1::uuid[])',
        [ids],
      );
    } else {
      await this.listingRepo.query(
        `INSERT INTO listing_reviews (listing_id, status, reviewed_by, reviewed_at)
         SELECT id, $2, $3, now() FROM unnest($1::uuid[]) AS id
         ON CONFLICT (listing_id) DO UPDATE
           SET status = EXCLUDED.status,
               reviewed_by = EXCLUDED.reviewed_by,
               reviewed_at = EXCLUDED.reviewed_at`,
        [ids, dto.status, user.id],
      );
    }
    return { updated: ids.length };
  }

  async patchStatus(id: string, dto: PatchStatusDto, user?: User) {
    return this.dataSource.transaction(async (em) => {
      const listing = await this.findAccessibleListing(id, user, em);
      if (!listing) throw new NotFoundException(`Listing ${id} not found`);

      if (listing.version !== dto.version) {
        throw new ConflictException({
          message:
            'This listing changed while you were editing. Please save again.',
          currentVersion: listing.version,
          yourVersion: dto.version,
        });
      }

      // ── Approve check: draft/ready → published requires listings.approve ──
      if (
        user &&
        dto.status === 'published' &&
        listing.status !== 'published'
      ) {
        const canApprove = await this.rbac.userHasPermission(
          user.id,
          'listings.approve',
        );
        if (!canApprove) {
          throw new ForbiddenException(
            'You do not have permission to approve listings for publication.',
          );
        }
      }

      const oldStatus = listing.status;
      const beforeSnapshot = { ...listing } as Record<string, unknown>;
      listing.status = dto.status;
      if (user) listing.updatedBy = user.id;
      if (dto.status === 'published' && !listing.publishedAt) {
        listing.publishedAt = new Date();
      }

      const saved = await em.save(ListingRecord, listing);
      const afterSnapshot = { ...saved } as Record<string, unknown>;

      const revision = em.create(ListingRevision, {
        listingId: id,
        version: saved.version,
        statusBefore: oldStatus,
        statusAfter: dto.status ?? oldStatus ?? 'draft',
        snapshot: afterSnapshot,
        changeReason: dto.reason ?? 'status_change',
        changedBy: user?.id ?? null,
      });
      await em.save(ListingRevision, revision);

      // ── Audit log entry (user-initiated only, requires org) ──
      if (user && saved.organizationId) {
        const actionLog = this.actionLogRepo.create({
          organizationId: saved.organizationId,
          userId: user.id,
          action: `listing.status_changed:${oldStatus}→${dto.status}`,
          beforeSnapshot: beforeSnapshot,
          afterSnapshot: afterSnapshot,
          result: 'success',
        });
        await this.actionLogRepo.save(actionLog);
      }

      return { listing: saved, revision };
    });
  }

  async softDelete(id: string, user: User) {
    // Soft-delete hides this listing instance. Same-SKU donor re-import may
    // create a NEW active row; this row stays deleted unless restore() is used.
    const listing = await this.findAccessibleListing(id, user);
    if (!listing) throw new NotFoundException(`Listing ${id} not found`);
    await this.listingRepo.softRemove(listing);
    return { success: true };
  }

  async restore(id: string, user: User) {
    const listing = await this.findAccessibleListing(
      id,
      user,
      this.dataSource.manager,
      true,
    );
    if (!listing) throw new NotFoundException(`Listing ${id} not found`);
    await this.listingRepo.recover(listing);
    return { listing };
  }

  async bulkUpdate(dto: BulkUpdateDto, user: User) {
    const updated: string[] = [];
    const failed: { id: string; error: string; conflict?: boolean }[] = [];

    for (const id of dto.ids) {
      try {
        await this.dataSource.transaction(async (em) => {
          const listing = await this.findAccessibleListing(id, user, em);
          if (!listing) {
            throw new NotFoundException(`Listing ${id} not found`);
          }

          const expectedVersion = dto.versions?.[id];
          if (
            expectedVersion !== undefined &&
            listing.version !== expectedVersion
          ) {
            throw new ConflictException({
              message:
                'This listing changed while you were editing. Please save again.',
              currentVersion: listing.version,
              yourVersion: expectedVersion,
            });
          }

          const changes: Record<string, unknown> = { ...dto.changes };
          if (dto.priceAdjust) {
            // % change of this listing's own price, rounded to cents (2026-12-19).
            const next = adjustedPrice(
              currentPrice(listing),
              dto.priceAdjust.mode,
              dto.priceAdjust.percentage,
            );
            changes.startPrice = priceColumns(next).startPrice;
          }
          Object.assign(listing, changes);
          // Same as a single edit (update()): numeric mirrors in memory, and a
          // price or quantity change reaches catalog_products and the SKU's
          // marketplace siblings. Before 2026-12-19 bulk edits skipped this, so a
          // bulk price change left the catalogue price and US/AU/DE siblings behind.
          this.applyDerivedNumericFields(listing, changes);
          listing.updatedBy = user.id;
          const saved = await em.save(ListingRecord, listing);
          await this.syncSharedPriceQuantityToCatalogAndSiblings(em, saved, changes);
        });
        updated.push(id);
      } catch (err) {
        const conflict = err instanceof ConflictException;
        failed.push({
          id,
          error: err instanceof Error ? err.message : 'Unknown error',
          ...(conflict ? { conflict: true } : {}),
        });
      }
    }

    return { updated: updated.length, failed };
  }

  async bulkApplyProfiles(
    dto: BulkProfilesDto,
    user: User,
  ): Promise<{ updated: number }> {
    const { shippingProfile, returnProfile, paymentProfile } = dto;
    if (!shippingProfile && !returnProfile && !paymentProfile) {
      throw new BadRequestException('At least one profile must be provided');
    }

    const listings = await this.findAccessibleListings(dto.ids, user);
    if (!listings.length) {
      throw new NotFoundException('No listings found for given IDs');
    }

    const manageAll = await this.rbac.userHasPermission(
      user.id,
      'teams.manage',
    );
    await this.teamsService.assertListingsTeamScope(
      listings.map((l) => ({ id: l.id, teamId: l.teamId })),
      user.id,
      manageAll,
      dto.teamIds,
    );

    for (const listing of listings) {
      if (shippingProfile) listing.shippingProfileName = shippingProfile;
      if (returnProfile) listing.returnProfileName = returnProfile;
      if (paymentProfile) listing.paymentProfileName = paymentProfile;
    }
    await this.listingRepo.save(listings);

    const skus = [
      ...new Set(
        listings
          .map((l) => l.customLabelSku)
          .filter((s): s is string => s != null && s !== ''),
      ),
    ];
    if (skus.length) {
      const productQb = this.catalogProductRepo
        .createQueryBuilder('p')
        .where('p.sku IN (:...skus)', { skus });
      const productScope = await this.automotiveScope.buildFilter(user, 'p');
      if (productScope)
        productQb.andWhere(productScope.sql, productScope.params);
      const products = await productQb.getMany();
      for (const product of products) {
        if (shippingProfile) product.shippingProfile = shippingProfile;
        if (returnProfile) product.returnProfile = returnProfile;
        if (paymentProfile) product.paymentProfile = paymentProfile;
      }
      if (products.length) {
        await this.catalogProductRepo.save(products);
      }
    }

    return { updated: listings.length };
  }

  async bulkSoftDelete(ids: string[], user: User) {
    const listings = await this.findAccessibleListings(ids, user);
    if (!listings.length)
      throw new NotFoundException('No listings found for given IDs');
    await this.listingRepo.softRemove(listings);
    return { deleted: listings.length };
  }

  async exportCsv(query: SearchQueryDto, user?: User): Promise<string> {
    const qb = this.listingRepo
      .createQueryBuilder('r')
      .select([
        'r.id',
        'r.customLabelSku',
        'r.title',
        'r.cBrand',
        'r.cType',
        'r.categoryId',
        'r.categoryName',
        'r.startPrice',
        'r.quantity',
        'r.conditionId',
        'r.cManufacturerPartNumber',
        'r.cOeOemPartNumber',
        'r.location',
        'r.format',
        'r.description',
        'r.itemPhotoUrl',
        'r.sourceFileName',
        'r.importedAt',
      ])
      .orderBy('r.importedAt', 'DESC')
      .limit(10000);

    const storeFilter = await this.buildStoreFilter(user);
    if (storeFilter) qb.andWhere(storeFilter.sql, storeFilter.params);

    if (query.q?.trim()) {
      qb.andWhere(
        '(r.customLabelSku ILIKE :q OR r.title ILIKE :q OR r.cBrand ILIKE :q)',
        { q: `%${query.q.trim()}%` },
      );
    }
    if (query.brands?.trim()) {
      const brandList = query.brands
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean);
      qb.andWhere('r.cBrand IN (:...brands)', { brands: brandList });
    }
    if (query.categories?.trim()) {
      const catList = query.categories
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      qb.andWhere('r.categoryId IN (:...cats)', { cats: catList });
    }
    if (query.conditions?.trim()) {
      const condList = query.conditions
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      qb.andWhere('r.conditionId IN (:...conds)', { conds: condList });
    }
    if (query.minPrice != null) {
      qb.andWhere('CAST(r.startPrice AS numeric) >= :minPrice', {
        minPrice: query.minPrice,
      });
    }
    if (query.maxPrice != null) {
      qb.andWhere('CAST(r.startPrice AS numeric) <= :maxPrice', {
        maxPrice: query.maxPrice,
      });
    }
    const studio = studioDayFilter(query.studioFrom, query.studioTo);
    if (studio) qb.andWhere(studio.sql, studio.params);

    const items = await qb.getMany();

    const headers = [
      'SKU',
      'Title',
      'Brand',
      'Type',
      'Category',
      'Price',
      'Qty',
      'Condition',
      'MPN',
      'OEM Part',
      'Location',
      'Format',
    ];
    const escape = (v: string | null | undefined) => {
      if (v == null) return '';
      const s = String(v);
      if (s.includes(',') || s.includes('"') || s.includes('\n'))
        return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const rows = items.map((r) =>
      [
        escape(r.customLabelSku),
        escape(r.title),
        escape(r.cBrand),
        escape(r.cType),
        escape(r.categoryName),
        escape(r.startPrice),
        escape(r.quantity),
        escape(r.conditionId),
        escape(r.cManufacturerPartNumber),
        escape(r.cOeOemPartNumber),
        escape(r.location),
        escape(r.format),
      ].join(','),
    );

    return [headers.join(','), ...rows].join('\n');
  }

  async getRevisions(
    listingId: string,
    limit: number,
    offset: number,
    user?: User,
  ) {
    await this.findAccessibleListing(listingId, user);
    const [revisions, total] = await this.revisionRepo.findAndCount({
      where: { listingId },
      order: { version: 'DESC' },
      take: limit,
      skip: offset,
    });
    return { total, revisions };
  }

  async getSummary(user?: User, vertical?: string) {
    const storeFilter = await this.buildStoreFilter(user);
    const verticalFilter = listingVerticalFilter(vertical);

    if (storeFilter && storeFilter.sql === '1=0') {
      return { totalRecords: 0, uniqueSkus: 0, files: 0 };
    }

    // The three figures come from one pass over the scoped rows (they were three scans).
    const aggregate = this.listingRepo
      .createQueryBuilder('r')
      .select('COUNT(*)', 'totalRecords')
      .addSelect('COUNT(DISTINCT r.customLabelSku)', 'uniqueSkus')
      .addSelect('COUNT(DISTINCT r.sourceFileName)', 'files');
    if (storeFilter) aggregate.where(storeFilter.sql, storeFilter.params);
    if (verticalFilter)
      aggregate.andWhere(verticalFilter.sql, verticalFilter.params);
    const row = await aggregate.getRawOne<{
      totalRecords: string;
      uniqueSkus: string;
      files: string;
    }>();

    return {
      totalRecords: Number(row?.totalRecords ?? 0),
      uniqueSkus: Number(row?.uniqueSkus ?? 0),
      files: Number(row?.files ?? 0),
    };
  }

  /** Returns distinct values for filter dropdowns. */
  async getFacets(user?: User) {
    const storeFilter = await this.buildStoreFilter(user);

    const brandsQb = this.listingRepo
      .createQueryBuilder('r')
      .select('r.cBrand', 'value')
      .addSelect('COUNT(*)', 'count')
      .where("r.cBrand IS NOT NULL AND r.cBrand != ''")
      .groupBy('r.cBrand');
    if (storeFilter) brandsQb.andWhere(storeFilter.sql, storeFilter.params);
    brandsQb.orderBy('count', 'DESC').limit(100);
    const brandsRaw = await brandsQb.getRawMany<{
      value: string;
      count: string;
    }>();

    const categoriesQb = this.listingRepo
      .createQueryBuilder('r')
      .select('r.categoryName', 'value')
      .addSelect('r.categoryId', 'id')
      .addSelect('COUNT(*)', 'count')
      .where("r.categoryName IS NOT NULL AND r.categoryName != ''")
      .groupBy('r.categoryName')
      .addGroupBy('r.categoryId');
    if (storeFilter) categoriesQb.andWhere(storeFilter.sql, storeFilter.params);
    categoriesQb.orderBy('count', 'DESC').limit(100);
    const categoriesRaw = await categoriesQb.getRawMany<{
      value: string;
      id: string;
      count: string;
    }>();

    const conditionsQb = this.listingRepo
      .createQueryBuilder('r')
      .select('r.conditionId', 'value')
      .addSelect('COUNT(*)', 'count')
      .where("r.conditionId IS NOT NULL AND r.conditionId != ''")
      .groupBy('r.conditionId');
    if (storeFilter) conditionsQb.andWhere(storeFilter.sql, storeFilter.params);
    conditionsQb.orderBy('count', 'DESC');
    const conditionsRaw = await conditionsQb.getRawMany<{
      value: string;
      count: string;
    }>();

    const sourceFilesQb = this.listingRepo
      .createQueryBuilder('r')
      .select('r.sourceFileName', 'value')
      .addSelect('COUNT(*)', 'count')
      .groupBy('r.sourceFileName');
    if (storeFilter)
      sourceFilesQb.andWhere(storeFilter.sql, storeFilter.params);
    sourceFilesQb.orderBy('count', 'DESC');
    const sourceFilesRaw = await sourceFilesQb.getRawMany<{
      value: string;
      count: string;
    }>();

    return {
      brands: brandsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      categories: categoriesRaw.map((r) => ({
        value: r.value,
        id: r.id,
        count: Number(r.count),
      })),
      conditions: conditionsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      sourceFiles: sourceFilesRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
    };
  }

  /* ── Import pipeline ────────────────────────────────────── */

  async importFromFolder(folderPath: string): Promise<ImportSummary> {
    const absoluteFolder = path.resolve(folderPath);
    const files = fs
      .readdirSync(absoluteFolder)
      .filter(
        (name) =>
          name.toLowerCase().endsWith('.xlsx') && !name.startsWith('~$'),
      )
      .map((name) => path.join(absoluteFolder, name))
      .sort();

    let importedRows = 0;
    let skippedRows = 0;
    let filesWithHeader = 0;

    for (const filePath of files) {
      const sourceFileName = path.basename(filePath);
      this.logger.log(`Reading ${sourceFileName} …`);

      const workbook = XLSX.readFile(filePath, { cellDates: false });
      const sheetName = 'Listings';
      const ws = workbook.Sheets[sheetName];

      if (!ws) {
        this.logger.warn(`  ⚠ No "Listings" sheet – skipping`);
        continue;
      }

      const allRows = XLSX.utils.sheet_to_json<(string | number | null)[]>(ws, {
        header: 1,
        raw: false,
        defval: null,
      });

      const headerRowIndex = this.findHeaderRow(allRows);
      if (headerRowIndex === null) {
        this.logger.warn(`  ⚠ Header row not found – skipping`);
        continue;
      }

      filesWithHeader += 1;
      const headerRow = allRows[headerRowIndex] ?? [];

      // Build column-index → entity-property mapping for this file
      const colMap = this.buildColumnMap(headerRow);

      // Batch inserts in chunks of 500
      const BATCH_SIZE = 500;
      const batch: Partial<ListingRecord>[] = [];

      for (
        let rowIdx = headerRowIndex + 1;
        rowIdx < allRows.length;
        rowIdx += 1
      ) {
        const row = allRows[rowIdx] ?? [];

        // Build entity values from column map
        const record: Partial<ListingRecord> = {
          sourceFileName,
          sourceFilePath: filePath,
          sheetName,
          sourceRowNumber: rowIdx + 1, // 1-based
        };

        let hasAnyData = false;

        for (const [colIdx, propName] of colMap.entries()) {
          const raw = row[colIdx];
          const val = this.cleanValue(raw);
          (record as Record<string, unknown>)[propName] = val;
          if (val !== null) {
            hasAnyData = true;
          }
        }

        const mm = extractMakeModelFromTitle(record.title ?? null);
        record.extractedMake = mm.make;
        record.extractedModel = mm.model;

        if (!hasAnyData) {
          skippedRows += 1;
          continue;
        }

        batch.push(record);

        if (batch.length >= BATCH_SIZE) {
          await this.upsertBatch(batch);
          importedRows += batch.length;
          batch.length = 0;
        }
      }

      // Flush remaining
      if (batch.length > 0) {
        await this.upsertBatch(batch);
        importedRows += batch.length;
        batch.length = 0;
      }

      this.logger.log(`  ✔ ${sourceFileName} done`);
    }

    const uniqueRow = await this.listingRepo
      .createQueryBuilder('r')
      .select('COUNT(DISTINCT r.customLabelSku)', 'uniqueSkus')
      .getRawOne<{ uniqueSkus: string }>();

    this.logger.log(
      `Import complete: ${importedRows} rows from ${filesWithHeader} files`,
    );

    return {
      scannedFiles: files.length,
      importedRows,
      skippedRows,
      filesWithHeader,
      uniqueSkus: Number(uniqueRow?.uniqueSkus ?? 0),
    };
  }

  /* ── Private helpers ────────────────────────────────────── */

  /** Organization, vertical, and store filter for automotive records. */
  private async buildStoreFilter(
    user?: User,
    alias = 'r',
  ): Promise<{
    sql: string;
    params: Record<string, string | string[]>;
  } | null> {
    const accessFilter = await this.automotiveScope.buildFilter(user, alias);
    const storeIds = await this.storeAccess.resolveStoreFilter(user);
    if (storeIds === undefined) return accessFilter;
    if (storeIds.length === 0) {
      return {
        sql: accessFilter
          ? `(${accessFilter.sql}) AND (${StoreAccessService.UNSCOPED_LISTINGS_SQL})`
          : StoreAccessService.UNSCOPED_LISTINGS_SQL,
        params: accessFilter?.params ?? {},
      };
    }
    return {
      sql: accessFilter
        ? `(${accessFilter.sql}) AND (${StoreAccessService.SCOPED_LISTINGS_SQL})`
        : StoreAccessService.SCOPED_LISTINGS_SQL,
      params: { ...(accessFilter?.params ?? {}), storeIds },
    };
  }

  private async findAccessibleListing(
    id: string,
    user?: User,
    manager: DataSource['manager'] = this.dataSource.manager,
    withDeleted = false,
  ): Promise<ListingRecord | null> {
    const qb = manager
      .createQueryBuilder(ListingRecord, 'r')
      .where('r.id = :id', { id });
    if (withDeleted) qb.withDeleted();
    const accessFilter = await this.buildStoreFilter(user, 'r');
    if (accessFilter) qb.andWhere(accessFilter.sql, accessFilter.params);
    return qb.getOne();
  }

  private async findAccessibleListings(
    ids: string[],
    user: User,
  ): Promise<ListingRecord[]> {
    if (!ids.length) return [];
    const qb = this.listingRepo
      .createQueryBuilder('r')
      .where('r.id IN (:...ids)', { ids });
    const accessFilter = await this.buildStoreFilter(user, 'r');
    if (accessFilter) qb.andWhere(accessFilter.sql, accessFilter.params);
    return qb.getMany();
  }

  /** Upsert a batch of partial records using ON CONFLICT */
  private async upsertBatch(rows: Partial<ListingRecord>[]) {
    const batch = await mergeIntoActiveListings(this.listingRepo, rows);
    if (batch.length === 0) return;
    await this.listingRepo
      .createQueryBuilder()
      .insert()
      .into(ListingRecord)
      .values(batch as object[])
      .orUpdate(UPSERT_COLUMNS as string[], [
        'sourceFileName',
        'sheetName',
        'sourceRowNumber',
      ])
      .execute();
  }

  /**
   * Find the header row index by locating the cell
   * containing "Custom label (SKU)".
   */
  private findHeaderRow(rows: (string | number | null)[][]): number | null {
    for (let r = 0; r < Math.min(rows.length, 20); r += 1) {
      const row = rows[r] ?? [];
      for (let c = 0; c < row.length; c += 1) {
        const norm = this.normalize(row[c]);
        if (norm === 'customlabelsku') {
          return r;
        }
      }
    }
    return null;
  }

  /**
   * Map column indices → entity property names based on header text.
   * The first column (Action) is matched by prefix since the
   * parenthetical parameters vary between files.
   */
  private buildColumnMap(
    headerRow: (string | number | null)[],
  ): Map<number, keyof ListingRecord> {
    const map = new Map<number, keyof ListingRecord>();

    for (let c = 0; c < headerRow.length; c += 1) {
      const raw = String(headerRow[c] ?? '').trim();
      if (!raw) continue;

      // Check for Action column (starts with *Action or Action)
      const stripped = raw.startsWith('*') ? raw.slice(1) : raw;
      if (/^action\s*\(/i.test(stripped)) {
        map.set(c, 'action');
        continue;
      }

      const key = raw.toLowerCase();
      const prop = HEADER_TO_PROPERTY[key];
      if (prop) {
        map.set(c, prop);
      }
    }

    return map;
  }

  private normalize(value: unknown): string {
    return String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  }

  private cleanValue(value: unknown): string | null {
    const str = String(value ?? '').trim();
    if (!str || /^nan$/i.test(str) || /^none$/i.test(str)) {
      return null;
    }
    return str;
  }

  private parseMoney(raw: string | null | undefined): number | null {
    if (raw == null || String(raw).trim() === '') return null;
    const cleaned = String(raw)
      .replace(/,/g, '.')
      .replace(/[^0-9.]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }

  private parseQty(raw: string | null | undefined): number | null {
    if (raw == null || String(raw).trim() === '') return null;
    const n = Number(String(raw).replace(/[^\d]/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  /**
   * Mirror text price/qty columns onto their numeric counterparts so
   * revision snapshots and in-request reads stay consistent with the
   * BEFORE UPDATE DB trigger (trg_sync_listing_prices).
   */
  private applyDerivedNumericFields(
    listing: ListingRecord,
    changes: Record<string, unknown>,
  ): void {
    if (changes.startPrice !== undefined) {
      listing.startPriceNum = this.parseMoney(listing.startPrice);
    }
    if (changes.quantity !== undefined) {
      listing.quantityNum = this.parseQty(listing.quantity);
    }
    if (changes.buyItNowPrice !== undefined) {
      listing.buyItNowPriceNum = this.parseMoney(listing.buyItNowPrice);
    }
    if (changes.bestOfferAutoAcceptPrice !== undefined) {
      listing.bestOfferAutoAcceptPriceNum = this.parseMoney(
        listing.bestOfferAutoAcceptPrice,
      );
    }
    if (changes.minimumBestOfferPrice !== undefined) {
      listing.minimumBestOfferPriceNum = this.parseMoney(
        listing.minimumBestOfferPrice,
      );
    }
    if (changes.shippingService1Cost !== undefined) {
      listing.shippingService1CostNum = this.parseMoney(
        listing.shippingService1Cost,
      );
    }
    if (changes.shippingService2Cost !== undefined) {
      listing.shippingService2CostNum = this.parseMoney(
        listing.shippingService2Cost,
      );
    }
  }

  /**
   * Reject SKU renames that would collide with an existing catalog product or
   * another active listing outside this row.
   */
  private async assertSkuRenameAllowed(
    em: DataSource['manager'],
    listing: ListingRecord,
    oldSku: string | null,
    changes: Record<string, unknown>,
  ): Promise<void> {
    if (changes.customLabelSku === undefined) return;
    const newSku =
      typeof changes.customLabelSku === 'string'
        ? changes.customLabelSku.trim() || null
        : (changes.customLabelSku as string | null);
    if (!newSku || newSku === oldSku) return;

    const productQb = em
      .createQueryBuilder(CatalogProduct, 'p')
      .where('p.sku = :sku', { sku: newSku });
    if (listing.organizationId) {
      productQb.andWhere('p.organizationId = :organizationId', {
        organizationId: listing.organizationId,
      });
    } else {
      productQb.andWhere('p.organizationId IS NULL');
    }
    if (listing.vertical) {
      productQb.andWhere('p.vertical = :vertical', {
        vertical: listing.vertical,
      });
    } else {
      productQb.andWhere('p.vertical IS NULL');
    }
    const conflictingProduct = await productQb.getOne();
    if (conflictingProduct) {
      throw new ConflictException(
        `SKU "${newSku}" is already used by another catalog product.`,
      );
    }

    const conflictingListing = await em
      .createQueryBuilder(ListingRecord, 'l')
      .where('l.customLabelSku = :sku', { sku: newSku })
      .andWhere('l.deletedAt IS NULL')
      .andWhere('l.id != :id', { id: listing.id })
      .andWhere(
        listing.organizationId
          ? 'l.organizationId = :organizationId'
          : 'l.organizationId IS NULL',
        listing.organizationId
          ? { organizationId: listing.organizationId }
          : {},
      )
      .andWhere(
        listing.vertical ? 'l.vertical = :vertical' : 'l.vertical IS NULL',
        listing.vertical ? { vertical: listing.vertical } : {},
      )
      .getOne();
    if (conflictingListing) {
      throw new ConflictException(
        `SKU "${newSku}" is already used by another listing.`,
      );
    }
  }

  /**
   * Renaming customLabelSku on one listing must also rename the linked
   * catalog_products.sku and every sibling listing_records row that shared
   * the previous SKU (US/AU/DE). Otherwise catalog join-by-SKU breaks.
   */
  private async syncSkuRenameToCatalogAndSiblings(
    em: {
      update: (
        entity: typeof ListingRecord | typeof CatalogProduct,
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => Promise<unknown>;
    },
    saved: ListingRecord,
    oldSku: string | null,
    changes: Record<string, unknown>,
  ): Promise<void> {
    if (changes.customLabelSku === undefined) return;

    const newSku = saved.customLabelSku?.trim() || null;
    if (!oldSku || oldSku === newSku) return;

    const scope = {
      organizationId: saved.organizationId ?? IsNull(),
      vertical: saved.vertical ?? IsNull(),
    };

    if (newSku) {
      await em.update(
        CatalogProduct,
        { sku: oldSku, ...scope },
        { sku: newSku },
      );
    }
    // Current row already has newSku; siblings still on oldSku.
    await em.update(
      ListingRecord,
      { customLabelSku: oldSku, ...scope },
      { customLabelSku: newSku },
    );
  }

  /**
   * Catalog inventory edits one listing_records row, but workbench / publish
   * and marketplace siblings (US/AU/DE) often read catalog_products.price or
   * another sibling. Keep shared price/qty aligned across the SKU.
   */
  /**
   * Price and quantity are shared by every marketplace version of a SKU
   * (owner decision D1, 2026-12-19). Quantity is copied as is. The price is
   * converted: `catalog_products.price` holds the US-dollar base and each
   * sibling row gets the base in its own currency (AU x1.55, DE x0.92; see
   * utils/marketplace-price.ts).
   *
   * Until 2026-12-19 the edited row's number was copied unchanged, so a US
   * edit wrote US dollars onto the AU and DE rows. Siblings on a marketplace
   * with no known rate keep their price.
   */
  private async syncSharedPriceQuantityToCatalogAndSiblings(
    em: EntityManager,
    saved: ListingRecord,
    changes: Record<string, unknown>,
  ): Promise<void> {
    const sku = saved.customLabelSku;
    if (!sku) return;

    const priceChanged = changes.startPrice !== undefined;
    const qtyChanged = changes.quantity !== undefined;
    if (!priceChanged && !qtyChanged) return;

    const scope = {
      organizationId: saved.organizationId ?? IsNull(),
      vertical: saved.vertical ?? IsNull(),
    };

    if (priceChanged) {
      const base = toBasePrice(saved.startPriceNum, saved.marketplace);
      if (base != null) {
        await em.update(CatalogProduct, { sku, ...scope }, { price: base });
        const siblings = await em.find(ListingRecord, {
          select: { id: true, marketplace: true },
          where: { customLabelSku: sku, ...scope, id: Not(saved.id) },
        });
        for (const sibling of siblings) {
          const price = fromBasePrice(base, sibling.marketplace);
          if (price == null) continue;
          await em.update(
            ListingRecord,
            { id: sibling.id },
            { startPrice: price.toFixed(2), startPriceNum: price },
          );
        }
      }
    }

    if (qtyChanged) {
      await em.update(
        CatalogProduct,
        { sku, ...scope },
        { quantity: saved.quantityNum },
      );
      await em.update(
        ListingRecord,
        { customLabelSku: sku, ...scope },
        {
          quantity: saved.quantity,
          quantityNum: saved.quantityNum,
        },
      );
    }
  }

  /** Compute field-level diff between two snapshots for audit logging */
  private computeDiff(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ): Record<string, { from: unknown; to: unknown }> {
    const diff: Record<string, { from: unknown; to: unknown }> = {};
    const tracked = new Set([
      'title',
      'startPrice',
      'quantity',
      'description',
      'conditionId',
      'buyItNowPrice',
      'bestOfferEnabled',
      'bestOfferAutoAcceptPrice',
      'minimumBestOfferPrice',
      'format',
      'duration',
      'location',
      'shippingService1Option',
      'shippingService1Cost',
      'shippingService2Option',
      'shippingService2Cost',
      'maxDispatchTime',
      'returnsAcceptedOption',
      'returnsWithinOption',
      'refundOption',
      'returnShippingCostPaidBy',
      'shippingProfileName',
      'returnProfileName',
      'paymentProfileName',
      'cBrand',
      'cType',
      'customLabelSku',
      'categoryId',
      'categoryName',
      'itemPhotoUrl',
      'startPriceNum',
      'quantityNum',
      'buyItNowPriceNum',
      'bestOfferAutoAcceptPriceNum',
      'minimumBestOfferPriceNum',
      'shippingService1CostNum',
      'shippingService2CostNum',
    ]);
    for (const key of tracked) {
      const fromVal = before[key];
      const toVal = after[key];
      if (JSON.stringify(fromVal) !== JSON.stringify(toVal)) {
        diff[key] = { from: fromVal, to: toVal };
      }
    }
    return diff;
  }
}
