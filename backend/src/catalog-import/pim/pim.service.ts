import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AutomotiveAccessScopeService } from '../../auth/automotive-access-scope.service.js';
import type { User } from '../../auth/entities/user.entity.js';
import { Store } from '../../channels/entities/store.entity.js';
import { StoreAccessService } from '../../channels/store-access.service.js';
import { VinDecodeService } from '../../fitment/vin-decode.service.js';
import { StockAccessService } from '../../stock/stock-access.service.js';
import { CatalogProduct } from '../entities/catalog-product.entity.js';
import type {
  PimCatalogQueryDto,
  PimDraftQueryDto,
  PimDraftReviewDto,
  PimInquiryDto,
  PimProductPatchDto,
} from './pim.dto.js';
import { isPimDate } from './pim-fields.js';

const PAGE_SIZE = 50;
const ACTIVE_SOURCES = ['blackline', 'owned_new', 'donor_600', 'new_vendor'];
const SCOPE_COLUMNS = [
  'p.id',
  'p.sku',
  'p.title',
  'p.mpn',
  'p.oemPartNumber',
  'p.price',
  'p.partType',
  'p.sourceFile',
  'p.pimStockSource',
  'p.pimProductionType',
  'p.pimProducedOn',
  'p.pimStockedOn',
  'p.pimPartClass',
  'p.pimEngineCondition',
  'p.pimReviewState',
  'p.pimReviewEvidence',
  'p.pimBinReference',
];

type Vehicle = { make: string; model: string; year: string };
type Inquiry = {
  eventId: string;
  partNumber: string;
  vehicle: Vehicle | null;
  createdAt: Date;
};
type DraftRow = {
  id: string;
  stagedSku: string;
  sku: string | null;
  title: string;
  price: string | null;
  firstPhoto: string | null;
  disposition: 'pending' | 'reviewed' | 'excluded';
  version: string;
  note: string | null;
  conditionId: string | null;
  inspection: CatalogProduct['pimReviewState'];
};

function normalizePartNumber(partNumber: string) {
  return partNumber.toLowerCase().replace(/[\s-]/g, '');
}

function exactFitment(vehicle: Vehicle) {
  return {
    fitMake: vehicle.make.trim().toLowerCase(),
    fitModel: vehicle.model.trim().toLowerCase(),
    fitYear: vehicle.year.trim(),
  };
}

const FITMENT_ROWS = `jsonb_array_elements(
  CASE WHEN jsonb_typeof(p.fitment_data) = 'array' THEN p.fitment_data ELSE '[]'::jsonb END
) AS fit`;
const FIT_MAKE = `lower(trim(coalesce(fit->>'Make', fit->>'make')))`;
const FIT_MODEL = `lower(trim(coalesce(fit->>'Model', fit->>'model')))`;
const DRAFT_VERSION = `md5(jsonb_build_array(p.sku, p.title, p.description, p.price, p.condition_id,
  p.image_urls, p.fitment_data, p.quantity, p.pim_stock_source, p.pim_production_type, p.pim_part_class,
  p.pim_review_state, p.pim_engine_condition)::text)`;
const DRAFT_DISPOSITION = `CASE WHEN d.disposition = 'reviewed' AND d.review_version IS DISTINCT FROM ${DRAFT_VERSION}
  THEN 'pending' ELSE d.disposition END`;
const LEGACY_PART_TYPES = {
  engine: [
    'engine',
    'engines',
    'engine assembly',
    'engine assemblies',
    'complete engine',
    'complete engines',
  ],
  bumper: [
    'bumper',
    'bumpers',
    'bumper assembly',
    'bumper assemblies',
    'bumper cover',
    'bumper covers',
  ],
};

@Injectable()
export class PimService {
  constructor(
    private readonly db: DataSource,
    private readonly automotive: AutomotiveAccessScopeService,
    private readonly stock: StockAccessService,
    private readonly vin: VinDecodeService,
    private readonly stores: StoreAccessService,
  ) {}

  async workspaces(user: User) {
    const access = (await this.automotive.buildFilter(user, 'p'))!;
    const rows = await this.db
      .getRepository(CatalogProduct)
      .createQueryBuilder('p')
      .select('p.organizationId', 'organizationId')
      .distinct(true)
      .where(access.sql, access.params)
      .getRawMany<{ organizationId: string | null }>();
    const organizationIds = rows.flatMap(({ organizationId }) => {
      const id = organizationId ?? access.legacyOrganizationId;
      return id ? [id] : [];
    });
    return { organizationIds: [...new Set(organizationIds)] };
  }

  private async products(user: User, org: string, manager = this.db.manager) {
    const access = await this.automotive.buildFilter(user, 'p', org);
    return manager
      .getRepository(CatalogProduct)
      .createQueryBuilder('p')
      .where(access!.sql, access!.params);
  }

  /** Products matching the PIM page's filters (also used by store lists). */
  async filteredProducts(user: User, query: PimCatalogQueryDto) {
    const {
      organizationId,
      q,
      source,
      production,
      partClass,
      engineCondition,
      review,
      make,
      minPrice,
      maxPrice,
      stockedFrom,
      stockedTo,
      dateAddedFrom,
      dateAddedTo,
    } = query;
    if (
      (stockedFrom && !isPimDate(stockedFrom)) ||
      (stockedTo && !isPimDate(stockedTo)) ||
      (stockedFrom && stockedTo && stockedFrom > stockedTo) ||
      (dateAddedFrom && !isPimDate(dateAddedFrom)) ||
      (dateAddedTo && !isPimDate(dateAddedTo)) ||
      (dateAddedFrom && dateAddedTo && dateAddedFrom > dateAddedTo) ||
      (minPrice != null && maxPrice != null && minPrice > maxPrice)
    ) {
      throw new BadRequestException('Enter a valid stock date and price range');
    }
    const qb = await this.products(user, organizationId);
    if (q?.trim()) {
      qb.andWhere(
        `(p.title ILIKE :q OR p.sku ILIKE :q OR p.mpn ILIKE :q OR p.oemPartNumber ILIKE :q)`,
        { q: `%${q.trim().replace(/[\\%_]/g, '\\$&')}%` },
      );
    }
    if (source === 'unclassified') qb.andWhere('p.pimStockSource IS NULL');
    else if (source) qb.andWhere('p.pimStockSource = :source', { source });
    if (production)
      qb.andWhere('p.pimProductionType = :production', { production });
    if (partClass === 'engine' || partClass === 'bumper') {
      qb.andWhere(
        `(p.pimPartClass = :partClass OR (p.pimPartClass IS NULL AND
        lower(trim(coalesce(nullif(trim(p.partType), ''), p.categoryName))) IN (:...classNames)))`,
        { partClass, classNames: LEGACY_PART_TYPES[partClass] },
      );
    } else if (partClass)
      qb.andWhere('p.pimPartClass = :partClass', { partClass });
    if (engineCondition)
      qb.andWhere('p.pimEngineCondition = :engineCondition', {
        engineCondition,
      });
    if (review) qb.andWhere('p.pimReviewState = :review', { review });
    if (make?.trim())
      qb.andWhere(
        `(lower(trim(p.donor_make)) = :make OR EXISTS (SELECT 1 FROM ${FITMENT_ROWS} WHERE ${FIT_MAKE} = :make))`,
        { make: make.trim().toLowerCase() },
      );
    if (minPrice != null) qb.andWhere('p.price >= :minPrice', { minPrice });
    if (maxPrice != null) qb.andWhere('p.price <= :maxPrice', { maxPrice });
    if (stockedFrom)
      qb.andWhere('p.pimStockedOn >= :stockedFrom', { stockedFrom });
    if (stockedTo) qb.andWhere('p.pimStockedOn <= :stockedTo', { stockedTo });
    // Date added = when the product entered the catalog (createdAt). Both
    // ends are inclusive calendar days, so "through" compares against the
    // start of the following day.
    if (dateAddedFrom)
      qb.andWhere('p.createdAt >= CAST(:dateAddedFrom AS date)', {
        dateAddedFrom,
      });
    if (dateAddedTo)
      qb.andWhere("p.createdAt < CAST(:dateAddedTo AS date) + INTERVAL '1 day'", {
        dateAddedTo,
      });
    return qb;
  }

  async list(user: User, query: PimCatalogQueryDto) {
    const [items, total] = await (await this.filteredProducts(user, query))
      .select(SCOPE_COLUMNS)
      .orderBy('p.createdAt', 'DESC')
      .addOrderBy('p.id', 'DESC')
      .skip(query.offset ?? 0)
      .take(PAGE_SIZE)
      .getManyAndCount();
    return { items, total, pageSize: PAGE_SIZE };
  }

  async production(user: User, org: string) {
    return (await this.products(user, org))
      .select('p.pim_produced_on::text', 'day')
      .addSelect('p.pimStockSource', 'source')
      .addSelect('p.pimProductionType', 'production')
      .addSelect('count(*)::int', 'count')
      .andWhere('p.pimProductionType IS NOT NULL')
      .andWhere(
        "p.pimProducedOn BETWEEN (now() AT TIME ZONE 'Asia/Karachi')::date - 30 AND (now() AT TIME ZONE 'Asia/Karachi')::date",
      )
      .groupBy('p.pimProducedOn, p.pimStockSource, p.pimProductionType')
      .orderBy('p.pimProducedOn', 'DESC')
      .getRawMany();
  }

  private async lockedProduct(
    user: User,
    org: string,
    id: string,
    manager: EntityManager,
  ) {
    const product = await (await this.products(user, org, manager))
      .andWhere('p.id = :id', { id })
      .setLock('pessimistic_write')
      .getOne();
    if (!product) throw new NotFoundException('PIM product was not found');
    return product;
  }

  async patch(user: User, org: string, id: string, patch: PimProductPatchDto) {
    return this.db.transaction(async (manager) => {
      const product = await this.lockedProduct(user, org, id, manager);
      const update = { ...patch };
      for (const date of [patch.pimProducedOn, patch.pimStockedOn]) {
        if (date != null && !isPimDate(date))
          throw new BadRequestException('Enter a valid calendar date');
      }
      if (patch.pimBinReference != null)
        update.pimBinReference = patch.pimBinReference.trim() || null;
      const next = { ...product, ...update };
      if (next.pimProductionType && next.pimStockSource !== 'blackline')
        throw new BadRequestException(
          'Studio and Catalog production belongs to Blackline stock',
        );
      if (next.pimEngineCondition && next.pimPartClass !== 'engine')
        throw new BadRequestException(
          'Set the part class to Engine before recording engine condition',
        );
      if (
        Object.entries(update).some(
          ([key, value]) => product[key as keyof PimProductPatchDto] !== value,
        )
      ) {
        Object.assign(product, update, {
          pimReviewState: 'pending',
          pimReviewEvidence: {},
        });
        await manager.save(CatalogProduct, product);
      }
      return { id, review: product.pimReviewState };
    });
  }

  async review(user: User, org: string, id: string, note?: string) {
    return this.db.transaction(async (manager) => {
      const product = await this.lockedProduct(user, org, id, manager);
      const now = new Date().toISOString();
      if (note !== undefined) {
        if (
          !product.pimStockSource ||
          !product.pimPartClass ||
          !product.imageUrls?.length ||
          (product.pimPartClass === 'engine' && !product.pimEngineCondition) ||
          (product.pimProductionType === 'catalog' &&
            !(Number(product.quantity) > 0))
        ) {
          throw new BadRequestException(
            'Review requires a stock source, part class, photos, engine condition for engines, and positive quantity for Catalog Listings',
          );
        }
        product.pimReviewState = 'submitted';
        product.pimReviewEvidence = {
          note: note.trim(),
          submittedBy: user.id,
          submittedAt: now,
        };
      } else {
        if (
          product.pimReviewState !== 'submitted' ||
          product.pimReviewEvidence.submittedBy === user.id
        )
          throw new ConflictException(
            'Approval requires a submitted inspection from another account',
          );
        product.pimReviewState = 'approved';
        product.pimReviewEvidence = {
          ...product.pimReviewEvidence,
          approvedBy: user.id,
          approvedAt: now,
        };
      }
      await manager.save(CatalogProduct, product);
      return { id, review: product.pimReviewState };
    });
  }

  async lookup(
    user: User,
    org: string,
    partNumber: string,
    vehicle: Vehicle | null,
  ) {
    const scope = await this.stock.scope(user, org);
    const normalized = normalizePartNumber(partNumber);
    const qb = await this.products(user, scope.organizationId);
    // Literal whole-number comparison. A donor VIN is not fitment evidence.
    qb.andWhere(
      'p.pim_stock_source IS NOT NULL AND p.pimStockSource IN (:...sources)',
      { sources: ACTIVE_SOURCES },
    ).andWhere(
      `(
        lower(regexp_replace(p.mpn, '[[:space:]-]', '', 'g')) = :normalized OR
        lower(regexp_replace(p.oem_part_number, '[[:space:]-]', '', 'g')) = :normalized
      )`,
      { normalized },
    );
    if (vehicle)
      qb.andWhere(
        `EXISTS (SELECT 1 FROM ${FITMENT_ROWS} WHERE ${FIT_MAKE} = :fitMake AND ${FIT_MODEL} = :fitModel
        AND trim(coalesce(fit->>'Year', fit->>'year')) = :fitYear)`,
        exactFitment(vehicle),
      );
    const products = await qb
      .select([
        'p.id',
        'p.title',
        'p.sku',
        'p.mpn',
        'p.oemPartNumber',
        'p.pimStockSource',
        'p.quantity',
      ])
      .orderBy('p.id', 'ASC')
      .take(101)
      .getMany();
    const params: unknown[] = [
      scope.organizationId,
      products.slice(0, 100).map((p) => p.id),
    ];
    const warehouseFilter = this.stock.warehouseFilter(scope, 'w.id', params);
    const levels: Array<{
      productId: string;
      itemId: string;
      warehouse: string;
      bin: string | null;
      available: number;
    }> = products.length
      ? await this.db.query(
          `
        SELECT i.catalog_product_id AS "productId", i.id AS "itemId", w.code AS warehouse, l.code AS bin, s.available
        FROM inventory_items i
        JOIN stock_levels s ON s.inventory_item_id = i.id AND s.organization_id = i.organization_id
        JOIN warehouses w ON w.id = s.warehouse_id AND w.organization_id = i.organization_id
        LEFT JOIN warehouse_locations l ON l.id = s.location_id AND l.warehouse_id = w.id AND l.organization_id = i.organization_id
        WHERE i.organization_id = $1 AND i.catalog_product_id = ANY($2::uuid[])
          AND i.vertical = 'automotive' AND i.status = 'active' AND w.active AND w.is_sellable
          AND (s.location_id IS NULL OR (l.active AND l.is_pickable))
          AND s.available > 0 AND ${warehouseFilter}
        ORDER BY w.code, l.code
      `,
          params,
        )
      : [];
    // Where each part sits (item_locations: SellerPundit / SalvageOS import or set in
    // Omni Core), matched on the stock label or the parent SKU.
    const skus = [
      ...new Set(
        products
          .slice(0, 100)
          .map((p) => p.sku?.trim().toUpperCase())
          .filter((s): s is string => !!s),
      ),
    ];
    const locationParams: unknown[] = [scope.organizationId, skus];
    const locationFilter = this.stock.warehouseFilter(
      scope,
      'il.warehouse_id',
      locationParams,
    );
    const locations: Array<{
      sku: string;
      parentSku: string | null;
      warehouse: string;
      warehouseName: string;
      bin: string | null;
      batchNo: string | null;
      sourceQuantity: number | null;
    }> = skus.length
      ? await this.db.query(
          `SELECT il.sku, il.parent_sku AS "parentSku", w.code AS warehouse, w.name AS "warehouseName",
                  l.code AS bin, il.batch_no AS "batchNo", il.source_quantity AS "sourceQuantity"
             FROM item_locations il
             JOIN warehouses w ON w.id = il.warehouse_id
             LEFT JOIN warehouse_locations l ON l.id = il.location_id
            WHERE il.organization_id = $1
              AND (upper(il.sku) = ANY($2::text[]) OR upper(il.parent_sku) = ANY($2::text[]))
              AND ${locationFilter}
            ORDER BY w.code, l.code
            LIMIT 1000`,
          locationParams,
        )
      : [];
    const locationsFor = (sku: string | null | undefined) => {
      const key = sku?.trim().toUpperCase();
      if (!key) return [];
      return locations.filter(
        (l) =>
          l.sku.toUpperCase() === key || l.parentSku?.toUpperCase() === key,
      );
    };
    return {
      vehicle,
      truncated: products.length > 100,
      matches: products.slice(0, 100).map(({ quantity, ...product }) => ({
        ...product,
        locations: locationsFor(product.sku),
        bins: levels.filter((level) => level.productId === product.id),
        vendorReportedQuantity:
          product.pimStockSource === 'new_vendor' ? quantity : null,
      })),
    };
  }

  async lookupRequest(
    user: User,
    org: string,
    partNumber: string,
    vin?: string,
  ) {
    await this.stock.scope(user, org);
    return this.lookup(user, org, partNumber, await this.decode(vin));
  }

  private async decode(vin?: string): Promise<Vehicle | null> {
    if (!vin) return null;
    const { make, model, year } = await this.vin.decode(vin.toUpperCase());
    if (!make?.trim() || !model?.trim() || !/^\d{4}$/.test(year?.trim()))
      throw new BadRequestException(
        'VIN lookup requires a decoded make, model and year',
      );
    return { make, model, year };
  }

  async inquiries(user: User, org: string): Promise<Inquiry[]> {
    const { organizationId } = await this.stock.scope(user, org);
    return this.db.query(
      `
      SELECT event_id AS "eventId", part_number AS "partNumber", vehicle, created_at AS "createdAt"
      FROM pim_inquiries WHERE organization_id = $1 ORDER BY created_at DESC, event_id LIMIT 100
    `,
      [organizationId],
    );
  }

  async receive(user: User, org: string, inquiry: PimInquiryDto) {
    const { organizationId } = await this.stock.scope(user, org);
    const eventId = inquiry.eventId.trim();
    const partNumber = inquiry.partNumber.trim();
    const vehicle = await this.decode(inquiry.vin);
    const result = await this.lookup(user, organizationId, partNumber, vehicle);
    await this.db.query(
      `
      INSERT INTO pim_inquiries (organization_id, event_id, part_number, vehicle)
      VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT DO NOTHING
    `,
      [
        organizationId,
        eventId,
        partNumber,
        vehicle ? JSON.stringify(vehicle) : null,
      ],
    );
    const [stored]: Inquiry[] = await this.db.query(
      'SELECT part_number AS "partNumber", vehicle FROM pim_inquiries WHERE organization_id = $1 AND event_id = $2',
      [organizationId, eventId],
    );
    if (
      normalizePartNumber(stored.partNumber) !==
        normalizePartNumber(partNumber) ||
      JSON.stringify(stored.vehicle && exactFitment(stored.vehicle)) !==
        JSON.stringify(vehicle && exactFitment(vehicle))
    ) {
      throw new ConflictException(
        'Inquiry event ID belongs to a different lookup',
      );
    }
    return { eventId, ...result };
  }

  async inquiryMatches(user: User, org: string, eventId: string) {
    const { organizationId } = await this.stock.scope(user, org);
    const [inquiry]: Inquiry[] = await this.db.query(
      'SELECT part_number AS "partNumber", vehicle FROM pim_inquiries WHERE organization_id = $1 AND event_id = $2',
      [organizationId, eventId],
    );
    if (!inquiry) throw new NotFoundException('Inquiry was not found');
    return this.lookup(
      user,
      organizationId,
      inquiry.partNumber,
      inquiry.vehicle,
    );
  }

  private async assertStore(user: User, organizationId: string, id: string) {
    await this.automotive.buildFilter(user, 'p', organizationId);
    if (
      !user.storeAccessAll &&
      !(await this.stores.getAccessibleStoreIds(user)).has(id)
    )
      throw new NotFoundException('eBay store was not found');
    if (
      !(await this.db
        .getRepository(Store)
        .existsBy({ id, organizationId, channel: 'ebay' }))
    )
      throw new NotFoundException('eBay store was not found');
  }

  async draftBatches(user: User, org: string, storeId: string) {
    await this.assertStore(user, org, storeId);
    return this.db.query<
      Array<{
        id: string;
        createdAt: Date;
        incomingCount: number;
        stagedCount: number;
      }>
    >(
      `
      SELECT id, created_at AS "createdAt", incoming_count AS "incomingCount", staged_count AS "stagedCount"
      FROM pim_draft_batches WHERE organization_id = $1 AND store_id = $2 ORDER BY created_at DESC, id LIMIT 50
    `,
      [org, storeId],
    );
  }

  async stageDrafts(user: User, org: string, storeId: string, skus: string[]) {
    await this.assertStore(user, org, storeId);
    const keys = [...new Set(skus.map((sku) => sku.trim()))].sort();
    const hash = createHash('sha256')
      .update(JSON.stringify(keys))
      .digest('hex');
    return this.db.transaction(async (manager) => {
      const [batch]: Array<{ id: string }> = await manager.query(
        `
        INSERT INTO pim_draft_batches (organization_id, store_id, input_hash, incoming_count)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (organization_id, store_id, input_hash) DO UPDATE SET incoming_count = excluded.incoming_count
        RETURNING id
      `,
        [org, storeId, hash, keys.length],
      );
      const [sql, params]: [string, unknown[]] = (
        await this.products(user, org, manager)
      )
        .andWhere('p.sku = ANY(CAST(:keys AS text[]))', { keys })
        .select('p.id', 'product_id')
        .addSelect('p.sku', 'sku')
        .getQueryAndParameters();
      await manager.query(
        `
        INSERT INTO pim_draft_rows (batch_id, product_id, sku)
        SELECT $${params.length + 1}::uuid, product_id, sku FROM (${sql}) AS eligible ON CONFLICT DO NOTHING
      `,
        [...params, batch.id],
      );
      const [row]: Array<{ count: number }> = await manager.query(
        'SELECT count(*)::int AS count FROM pim_draft_rows WHERE batch_id = $1',
        [batch.id],
      );
      if (!row.count)
        throw new BadRequestException(
          'Import the matching catalog SKUs before staging drafts',
        );
      await manager.query(
        'UPDATE pim_draft_batches SET staged_count = $1 WHERE id = $2',
        [row.count, batch.id],
      );
      return { id: batch.id, stagedCount: row.count };
    });
  }

  private async draftRowsQuery(
    user: User,
    org: string,
    storeId: string,
    batchId: string,
  ) {
    await this.assertStore(user, org, storeId);
    return (await this.products(user, org))
      .innerJoin('pim_draft_rows', 'd', 'd.product_id = p.id')
      .innerJoin('pim_draft_batches', 'b', 'b.id = d.batch_id')
      .andWhere(
        'b.id = :batchId AND b.store_id = :storeId AND b.organization_id = :org',
        { batchId, storeId, org },
      );
  }

  async draftRows(
    user: User,
    storeId: string,
    batchId: string,
    query: PimDraftQueryDto,
  ) {
    const qb = await this.draftRowsQuery(
      user,
      query.organizationId,
      storeId,
      batchId,
    );
    if (query.disposition)
      qb.andWhere(`(${DRAFT_DISPOSITION}) = :disposition`, {
        disposition: query.disposition,
      });
    const offset = query.offset ?? 0;
    const rows = await qb
      .select('p.id', 'id')
      .addSelect('d.sku', 'stagedSku')
      .addSelect('p.sku', 'sku')
      .addSelect('p.title', 'title')
      .addSelect('p.price', 'price')
      .addSelect('p.image_urls[1]', 'firstPhoto')
      .addSelect(DRAFT_DISPOSITION, 'disposition')
      .addSelect(DRAFT_VERSION, 'version')
      .addSelect('d.note', 'note')
      .addSelect('p.conditionId', 'conditionId')
      .addSelect('p.pimReviewState', 'inspection')
      .orderBy('d.sku', 'ASC')
      .addOrderBy('p.id', 'ASC')
      .offset(offset)
      .limit(PAGE_SIZE + 1)
      .getRawMany<DraftRow>();
    return {
      items: rows.slice(0, PAGE_SIZE),
      hasMore: rows.length > PAGE_SIZE,
      pageSize: PAGE_SIZE,
    };
  }

  async reviewDraft(
    user: User,
    org: string,
    storeId: string,
    batchId: string,
    id: string,
    dto: PimDraftReviewDto,
  ) {
    const [sql, params]: [string, unknown[]] = (
      await this.draftRowsQuery(user, org, storeId, batchId)
    )
      .andWhere('p.id = :id', { id })
      .andWhere(`${DRAFT_VERSION} = :version`, { version: dto.version })
      .andWhere(dto.disposition === 'reviewed' ? 'p.sku = d.sku' : 'TRUE')
      .select('p.id')
      .getQueryAndParameters();
    const [row] = await this.db.query<Array<{ id: string }>>(
      `
      WITH updated AS (
        UPDATE pim_draft_rows SET disposition = $${params.length + 2}, note = $${params.length + 3},
          reviewed_by = $${params.length + 4}, review_version = $${params.length + 5}, reviewed_at = now()
        WHERE batch_id = $${params.length + 1} AND product_id IN (${sql}) RETURNING product_id
      )
      SELECT product_id AS id FROM updated
    `,
      [
        ...params,
        batchId,
        dto.disposition,
        dto.note.trim(),
        user.id,
        dto.version,
      ],
    );
    if (!row)
      throw new ConflictException(
        'The draft changed or is no longer available. Reopen it before saving the review.',
      );
    return row;
  }

  async draftSales(
    user: User,
    org: string,
    storeId: string,
    batchId: string,
    productId: string,
  ) {
    const draft = await (await this.draftRowsQuery(user, org, storeId, batchId))
      .andWhere('p.id = :productId AND p.sku = d.sku', { productId })
      .select('d.sku', 'sku')
      .getRawOne<{ sku: string }>();
    if (!draft)
      throw new NotFoundException('Current PIM draft SKU was not found');
    const rows = await this.db.query<
      Array<{
        currency: string;
        observations: number;
        min: string;
        median: string;
        max: string;
        latestOrderAt: Date;
      }>
    >(
      `
      SELECT trim(o.currency) AS currency, count(*)::int AS observations,
        min(i.unit_price) AS min,
        CAST(percentile_cont(0.5) WITHIN GROUP (ORDER BY i.unit_price) AS numeric(12,2)) AS median,
        max(i.unit_price) AS max, max(o.ordered_at) AS "latestOrderAt"
      FROM orders o
      JOIN order_items i ON i.order_id = o.id
      WHERE o.store_id = $1 AND o.channel = 'ebay' AND i.sku = $2
        AND o.ordered_at >= now() - interval '365 days' AND o.ordered_at <= now()
        AND o.cancelled_at IS NULL AND o.refunded_at IS NULL AND o.refund_amount = 0
        AND o.status NOT IN ('cancelled', 'refunded', 'refund_requested', 'disputed')
        AND coalesce(o.channel_status, '') NOT IN ('cancelled', 'cancel_requested', 'refunded', 'partly_refunded', 'awaiting_payment', 'payment_failed')
        AND upper(coalesce(o.channel_status_detail->>'payment', '')) NOT IN ('FULLY_REFUNDED', 'PARTIALLY_REFUNDED', 'PENDING', 'FAILED')
        AND (o.paid_at IS NOT NULL OR o.status IN ('paid', 'shipped', 'delivered', 'completed')
          OR o.channel_status IN ('shipped', 'partly_shipped')
          OR upper(o.channel_status_detail->>'payment') = 'PAID')
        AND i.quantity = 1 AND i.unit_price > 0
      GROUP BY o.currency ORDER BY o.currency
      `,
      [storeId, draft.sku],
    );
    return { sku: draft.sku, windowDays: 365, rows };
  }
}
