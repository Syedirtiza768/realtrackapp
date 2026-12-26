import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  CreateItemLocationDto,
  ImportLocationRowDto,
  ImportLocationRowsDto,
  ImportStructureDto,
  ItemLocationsQueryDto,
  LocationImportSource,
  UpdateItemLocationDto,
} from './dto/item-locations.dto.js';
import {
  ImportWarehouseSheetDto,
  SheetRowDto,
} from './dto/warehouse-sheet.dto.js';
import { StockAccessService, StockScope } from './stock-access.service.js';
import {
  boxCode,
  GONE_STATES,
  LOCATION_STATE_SQL,
  SHEET_SOURCE,
  skuKey,
  skuKeySql,
  STILL_THERE,
} from './warehouse-sheet.util.js';

class DryRunRollback<T> extends Error {
  constructor(readonly report: T) {
    super('dry run');
  }
}

/** Collapses whitespace (some source SKUs contain line breaks) and trims. */
export function normalizeSku(value: string | null | undefined): string {
  return (value ?? '').split(/\s+/).filter(Boolean).join(' ');
}

const clean = (v: string | null | undefined) => {
  const t = (v ?? '').trim();
  return t ? t : null;
};

export interface LocationParts {
  rackCode?: string | null;
  shelfCode?: string | null;
  binCode?: string | null;
}

/**
 * Bin code for an imported rack / shelf / bin: the codes joined with "-", upper case
 * (rack R1, shelf S3, bin B1 → "R1-S3-B1"; rack only → "R1"). null when no part is set.
 */
export function locationCodeFor(parts: LocationParts): string | null {
  const codes = [parts.rackCode, parts.shelfCode, parts.binCode]
    .map((c) => clean(c)?.toUpperCase())
    .filter((c): c is string => !!c);
  return codes.length ? codes.join('-').slice(0, 60) : null;
}

/** External id of the deepest level a row points at (`bin:<id>`, `shelf:<id>`, `rack:<id>`). */
export function locationExternalId(row: {
  rackId?: string | null;
  shelfId?: string | null;
  binId?: string | null;
}): string | null {
  if (clean(row.binId)) return `bin:${clean(row.binId)}`;
  if (clean(row.shelfId)) return `shelf:${clean(row.shelfId)}`;
  if (clean(row.rackId)) return `rack:${clean(row.rackId)}`;
  return null;
}

export interface StructureImportReport {
  dryRun: boolean;
  source: LocationImportSource;
  warehouses: {
    created: number;
    linked: number;
    updated: number;
    unchanged: number;
  };
  locations: {
    created: number;
    linked: number;
    updated: number;
    unchanged: number;
  };
  skipped: Array<{ kind: string; id: string; reason: string }>;
}

export interface RowsImportReport {
  dryRun: boolean;
  source: LocationImportSource | typeof SHEET_SOURCE;
  rows: number;
  created: number;
  moved: number;
  updated: number;
  unchanged: number;
  keptOmniEdits: number;
  skipped: number;
  warehousesCreated: number;
  locationsCreated: number;
  knownInOmni: number;
  byWarehouse: Record<string, number>;
  problems: Array<{ sku: string; reason: string }>;
  unknownSkuSamples: string[];
}

export interface SheetImportReport extends RowsImportReport {
  warehouse: { id: string; code: string; name: string; created: boolean };
  /** SKUs written differently on the sheet and in the catalogue. */
  respelled: { count: number; samples: Array<{ sheet: string; sku: string }> };
  /** Items of an earlier sheet of this warehouse that this one doesn't list. */
  missing: { count: number; removed: boolean; samples: string[] };
  /** How this warehouse stands after the import, by state. */
  states: Record<string, number>;
}

/**
 * Item locations: which warehouse (and bin) each SKU sits in.
 * Imported from SellerPundit / SalvageOS and editable in Omni Core. Never touches the
 * stock ledger or any product quantity. See docs/architecture/WAREHOUSE_INVENTORY.md.
 */
@Injectable()
export class ItemLocationsService {
  private readonly logger = new Logger(ItemLocationsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly access: StockAccessService,
  ) {}

  /* ── Reading ────────────────────────────────────────────────────── */

  private static readonly SELECT = `
    WITH ${LOCATION_STATE_SQL}
    SELECT il.id, il.sku, il.parent_sku AS "parentSku", il.title,
           il.warehouse_id AS "warehouseId", w.code AS "warehouseCode", w.name AS "warehouseName",
           il.location_id AS "locationId", l.code AS "locationCode",
           l.rack, l.shelf, l.bin,
           il.batch_no AS "batchNo", il.source_quantity AS "sourceQuantity",
           il.source, il.external_id AS "externalId", il.external_synced_at AS "externalSyncedAt",
           il.edited_in_omni_at AS "editedInOmniAt", il.needs_push AS "needsPush", il.note,
           il.sales_from AS "salesFrom", st.state, st.on_hand AS "onHand", st.reserved,
           CASE WHEN st.state IS NOT NULL THEN
             (SELECT string_agg(DISTINCT ow.code, ', ') FROM item_locations oi JOIN warehouses ow ON ow.id = oi.warehouse_id
               WHERE oi.organization_id = il.organization_id AND oi.sku_key = il.sku_key AND oi.id <> il.id
                 AND COALESCE(oi.source_quantity, 1) > 0) END AS "alsoIn",
           u.email AS "updatedByEmail", il.created_at AS "createdAt", il.updated_at AS "updatedAt"
      FROM item_locations il
      JOIN warehouses w ON w.id = il.warehouse_id
      LEFT JOIN warehouse_locations l ON l.id = il.location_id
      LEFT JOIN st ON st.id = il.id
      LEFT JOIN users u ON u.id = il.updated_by`;

  async list(scope: StockScope, q: ItemLocationsQueryDto) {
    const params: unknown[] = [scope.organizationId];
    const where = [
      'il.organization_id = $1',
      this.access.warehouseFilter(scope, 'il.warehouse_id', params),
    ];
    if (q.warehouseId) {
      this.access.assertWarehouse(scope, q.warehouseId);
      params.push(q.warehouseId);
      where.push(`il.warehouse_id = $${params.length}`);
    }
    if (q.locationId) {
      params.push(q.locationId);
      where.push(`il.location_id = $${params.length}`);
    }
    if (q.source) {
      params.push(q.source);
      where.push(`il.source = $${params.length}`);
    }
    if (q.filter === 'unbinned') where.push('il.location_id IS NULL');
    if (q.filter === 'needs_push') where.push('il.needs_push');
    if (q.filter === 'edited') where.push('il.edited_in_omni_at IS NOT NULL');
    if (
      ['in_stock', 'reserved', 'check', ...GONE_STATES].includes(q.filter ?? '')
    ) {
      params.push(q.filter);
      where.push(`st.state = $${params.length}`);
    } else where.push(STILL_THERE);
    const term = q.q?.trim();
    if (term) {
      params.push(term.toUpperCase());
      const exact = params.length;
      params.push(`%${term.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      const like = params.length;
      where.push(
        `(upper(il.sku) = $${exact} OR upper(il.parent_sku) = $${exact}
          OR il.sku ILIKE $${like} OR il.parent_sku ILIKE $${like} OR il.title ILIKE $${like}
          OR il.batch_no ILIKE $${like} OR l.code ILIKE $${like})`,
      );
    }
    const limit = q.limit ?? 50;
    const offset = q.offset ?? 0;
    const filter = where.join(' AND ');
    const [{ total }] = await this.db.query(
      `WITH ${LOCATION_STATE_SQL}
       SELECT count(*)::int total FROM item_locations il
         LEFT JOIN warehouse_locations l ON l.id = il.location_id
         LEFT JOIN st ON st.id = il.id
        WHERE ${filter}`,
      params,
    );
    const items = await this.db.query(
      `${ItemLocationsService.SELECT}
        WHERE ${filter}
        ORDER BY ${term ? `(upper(il.sku) = $${params.length - 1} OR upper(il.parent_sku) = $${params.length - 1}) DESC,` : ''}
                 il.sku, w.code
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    return { total, limit, offset, items };
  }

  async summary(scope: StockScope) {
    const params: unknown[] = [scope.organizationId];
    const filter = this.access.warehouseFilter(
      scope,
      'il.warehouse_id',
      params,
    );
    const byWarehouse = await this.db.query(
      `WITH ${LOCATION_STATE_SQL}
       SELECT w.id AS "warehouseId", w.code, w.name, count(*)::int AS skus,
              count(*) FILTER (WHERE il.location_id IS NOT NULL)::int AS binned,
              count(*) FILTER (WHERE st.state = 'reserved')::int AS reserved
         FROM item_locations il JOIN warehouses w ON w.id = il.warehouse_id
         LEFT JOIN st ON st.id = il.id
        WHERE il.organization_id = $1 AND ${filter} AND ${STILL_THERE}
        GROUP BY w.id ORDER BY count(*) DESC`,
      params,
    );
    const [totals] = await this.db.query(
      `WITH ${LOCATION_STATE_SQL}
       SELECT count(*) FILTER (WHERE ${STILL_THERE})::int AS total,
              count(*) FILTER (WHERE il.location_id IS NULL AND ${STILL_THERE})::int AS unbinned,
              count(*) FILTER (WHERE il.needs_push)::int AS "needsPush",
              count(*) FILTER (WHERE il.source = 'sellerpundit')::int AS "fromSellerPundit",
              count(st.id)::int AS followed,
              count(*) FILTER (WHERE st.state = 'reserved')::int AS reserved,
              count(*) FILTER (WHERE st.state = 'sent')::int AS sent,
              count(*) FILTER (WHERE st.state = 'check')::int AS "toCheck",
              max(il.external_synced_at) AS "lastImportAt"
         FROM item_locations il LEFT JOIN st ON st.id = il.id
        WHERE il.organization_id = $1 AND ${filter}`,
      params,
    );
    return { ...totals, byWarehouse };
  }

  /**
   * Locations for a set of SKUs, matched on the parent SKU or on the stock label,
   * whatever spaces and signs the label is written with.
   */
  async bySkus(scope: StockScope, rawSkus: string[]) {
    const skus = [
      ...new Set(
        rawSkus.map((s) => normalizeSku(s).toUpperCase()).filter(Boolean),
      ),
    ].slice(0, 500);
    if (!skus.length) return { locations: {} };
    const params: unknown[] = [scope.organizationId, skus, skus.map(skuKey)];
    const filter = this.access.warehouseFilter(
      scope,
      'il.warehouse_id',
      params,
    );
    const rows = await this.db.query(
      `${ItemLocationsService.SELECT}
        WHERE il.organization_id = $1 AND ${filter}
          AND (il.sku_key = ANY($3::text[]) OR upper(il.parent_sku) = ANY($2::text[]))
          AND COALESCE(st.state, '') <> 'removed'
        ORDER BY il.sku, w.code
        LIMIT 2000`,
      params,
    );
    const out: Record<string, unknown[]> = {};
    for (const key of skus) out[key] = [];
    for (const r of rows)
      for (const key of skus)
        if (skuKey(key) === skuKey(r.sku) || key === r.parentSku?.toUpperCase())
          out[key].push(r);
    return { locations: out };
  }

  async get(scope: StockScope, id: string) {
    const [row] = await this.db.query(
      `${ItemLocationsService.SELECT} WHERE il.id = $2 AND il.organization_id = $1`,
      [scope.organizationId, id],
    );
    if (!row) throw new NotFoundException('Item location not found');
    this.access.assertWarehouse(scope, row.warehouseId);
    // The orders behind "reserved" and "sent". Order number and store only: this
    // page is open to people who may not see buyers.
    const orders = row.state
      ? await this.db.query(
          `SELECT o.external_order_id AS "orderId", s.store_name AS store, o.channel_status AS status, o.ordered_at AS "orderedAt"
             FROM order_items i JOIN orders o ON o.id = i.order_id JOIN stores s ON s.id = o.store_id
            WHERE s.organization_id = $1 AND ${skuKeySql('i.sku')} = $2
              AND o.ordered_at >= COALESCE($3::timestamptz, '-infinity'::timestamptz)
            ORDER BY o.ordered_at DESC LIMIT 20`,
          [scope.organizationId, skuKey(row.sku), row.salesFrom],
        )
      : [];
    return { ...row, orders };
  }

  async history(scope: StockScope, id: string) {
    await this.get(scope, id);
    return this.db.query(
      `SELECT e.id, e.event_type AS "eventType", e.source, e.note, e.created_at AS "createdAt",
              fw.code AS "fromWarehouseCode", fl.code AS "fromLocationCode", e.from_batch_no AS "fromBatchNo",
              tw.code AS "toWarehouseCode", tl.code AS "toLocationCode", e.to_batch_no AS "toBatchNo",
              u.email AS "actorEmail"
         FROM item_location_events e
         LEFT JOIN warehouses fw ON fw.id = e.from_warehouse_id
         LEFT JOIN warehouse_locations fl ON fl.id = e.from_location_id
         LEFT JOIN warehouses tw ON tw.id = e.to_warehouse_id
         LEFT JOIN warehouse_locations tl ON tl.id = e.to_location_id
         LEFT JOIN users u ON u.id = e.actor_user_id
        WHERE e.item_location_id = $1
        ORDER BY e.created_at DESC
        LIMIT 200`,
      [id],
    );
  }

  /* ── Editing in Omni Core ───────────────────────────────────────── */

  private async assertTarget(
    em: EntityManager,
    scope: StockScope,
    warehouseId: string,
    locationId: string | null,
  ) {
    const [wh] = await em.query(
      `SELECT id, active FROM warehouses WHERE id = $1 AND organization_id = $2`,
      [warehouseId, scope.organizationId],
    );
    if (!wh)
      throw new BadRequestException('Unknown warehouse for this workspace');
    if (!wh.active) throw new BadRequestException('That warehouse is inactive');
    this.access.assertWarehouse(scope, warehouseId);
    if (!locationId) return;
    const [loc] = await em.query(
      `SELECT warehouse_id, active FROM warehouse_locations WHERE id = $1 AND organization_id = $2`,
      [locationId, scope.organizationId],
    );
    if (!loc) throw new BadRequestException('Unknown bin for this workspace');
    if (loc.warehouse_id !== warehouseId)
      throw new BadRequestException('That bin is in a different warehouse');
    if (!loc.active) throw new BadRequestException('That bin is inactive');
  }

  async create(scope: StockScope, dto: CreateItemLocationDto) {
    const sku = normalizeSku(dto.sku);
    if (!sku) throw new BadRequestException('SKU is required');
    const id = await this.db.transaction(async (em) => {
      const locationId = dto.locationId ?? null;
      await this.assertTarget(em, scope, dto.warehouseId, locationId);
      const [dupe] = await em.query(
        `SELECT id FROM item_locations WHERE organization_id = $1 AND upper(sku) = upper($2) AND warehouse_id = $3 LIMIT 1`,
        [scope.organizationId, sku, dto.warehouseId],
      );
      if (dupe)
        throw new BadRequestException(
          `${sku} already has a location in that warehouse; move it instead`,
        );
      const [row] = await em.query(
        `INSERT INTO item_locations (organization_id, sku, parent_sku, title, warehouse_id, location_id, batch_no,
                                     source, note, updated_by, edited_in_omni_at, source_quantity, sales_from)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'omni',$8,$9, now(), $10::int, CASE WHEN $10::int IS NOT NULL THEN now() END) RETURNING id`,
        [
          scope.organizationId,
          sku,
          clean(normalizeSku(dto.parentSku)),
          clean(dto.title),
          dto.warehouseId,
          locationId,
          clean(dto.batchNo),
          clean(dto.note),
          scope.userId,
          dto.quantity ?? null,
        ],
      );
      await em.query(
        `INSERT INTO item_location_events (organization_id, item_location_id, event_type, to_warehouse_id, to_location_id,
                                           to_batch_no, source, note, actor_user_id)
         VALUES ($1,$2,'created',$3,$4,$5,'omni',$6,$7)`,
        [
          scope.organizationId,
          row.id,
          dto.warehouseId,
          locationId,
          clean(dto.batchNo),
          clean(dto.note),
          scope.userId,
        ],
      );
      return row.id;
    });
    return this.get(scope, id);
  }

  async update(scope: StockScope, id: string, dto: UpdateItemLocationDto) {
    await this.db.transaction(async (em) => {
      const [cur] = await em.query(
        `SELECT id, warehouse_id, location_id, batch_no, note, source FROM item_locations
          WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [id, scope.organizationId],
      );
      if (!cur) throw new NotFoundException('Item location not found');
      this.access.assertWarehouse(scope, cur.warehouse_id);

      const warehouseId = dto.warehouseId ?? cur.warehouse_id;
      const warehouseChanged = warehouseId !== cur.warehouse_id;
      // Moving to another warehouse without naming a bin leaves the bin unknown.
      const locationId =
        dto.locationId !== undefined
          ? dto.locationId
          : warehouseChanged
            ? null
            : cur.location_id;
      const batchNo =
        dto.batchNo !== undefined ? clean(dto.batchNo) : cur.batch_no;
      const note = dto.note !== undefined ? clean(dto.note) : cur.note;
      const moved = warehouseChanged || locationId !== cur.location_id;
      const back = !!dto.backInStock;
      if (!moved && !back && batchNo === cur.batch_no && note === cur.note)
        return;
      if (moved) await this.assertTarget(em, scope, warehouseId, locationId);

      await em.query(
        `UPDATE item_locations
            SET warehouse_id = $2, location_id = $3, batch_no = $4, note = $5,
                -- "It came back" doesn't change the place: the next sheet may still correct it.
                edited_in_omni_at = CASE WHEN $8 THEN now() ELSE edited_in_omni_at END,
                needs_push = (source = 'sellerpundit'),
                sales_from = CASE WHEN $7 THEN now() ELSE sales_from END,
                source_quantity = CASE WHEN $7 THEN GREATEST(source_quantity, 1) ELSE source_quantity END,
                updated_by = $6, updated_at = now()
          WHERE id = $1`,
        [
          id,
          warehouseId,
          locationId,
          batchNo,
          note,
          scope.userId,
          back,
          moved || batchNo !== cur.batch_no || note !== cur.note,
        ],
      );
      await em.query(
        `INSERT INTO item_location_events (organization_id, item_location_id, event_type,
                                           from_warehouse_id, from_location_id, to_warehouse_id, to_location_id,
                                           from_batch_no, to_batch_no, source, note, actor_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'omni',$10,$11)`,
        [
          scope.organizationId,
          id,
          moved ? 'moved' : 'updated',
          cur.warehouse_id,
          cur.location_id,
          warehouseId,
          locationId,
          cur.batch_no,
          batchNo,
          [
            back ? 'Back in stock' : null,
            dto.note !== undefined ? clean(dto.note) : null,
          ]
            .filter(Boolean)
            .join('. ') || null,
          scope.userId,
        ],
      );
    });
    return this.get(scope, id);
  }

  /* ── Import: storage structure ──────────────────────────────────── */

  async importStructure(
    scope: StockScope,
    dto: ImportStructureDto,
  ): Promise<StructureImportReport> {
    const dryRun = dto.dryRun ?? true;
    return this.runImport(dryRun, async (em) => {
      const report: StructureImportReport = {
        dryRun,
        source: dto.source,
        warehouses: { created: 0, linked: 0, updated: 0, unchanged: 0 },
        locations: { created: 0, linked: 0, updated: 0, unchanged: 0 },
        skipped: [],
      };
      const whBySourceId = new Map<string, string>();
      for (const w of dto.warehouses) {
        const res = await this.upsertWarehouse(em, scope, dto.source, {
          externalId: w.id,
          code: w.warehouseCode,
          name: w.warehouseName,
          address: w.warehouseAddress ?? null,
          active: w.isActive ?? true,
        });
        if (!res) {
          report.skipped.push({
            kind: 'warehouse',
            id: w.id,
            reason: `Invalid code "${w.warehouseCode}"`,
          });
          continue;
        }
        report.warehouses[res.outcome]++;
        whBySourceId.set(w.id, res.id);
      }

      const racks = new Map((dto.racks ?? []).map((r) => [String(r.id), r]));
      const shelves = new Map(
        (dto.shelves ?? []).map((s) => [String(s.id), s]),
      );
      const levels: Array<{
        kind: string;
        id: string;
        warehouseSourceId?: string;
        parts: LocationParts;
        description?: string | null;
        active: boolean;
      }> = [];
      for (const r of racks.values())
        levels.push({
          kind: 'rack',
          id: String(r.id),
          warehouseSourceId: r.warehouse_id,
          parts: { rackCode: r.rackCode },
          description: r.description,
          active: r.isActive ?? true,
        });
      for (const s of shelves.values()) {
        const rack = racks.get(String(s.rack_id));
        levels.push({
          kind: 'shelf',
          id: String(s.id),
          warehouseSourceId: rack?.warehouse_id,
          parts: { rackCode: rack?.rackCode, shelfCode: s.shelfCode },
          description: s.description,
          active: s.isActive ?? true,
        });
      }
      for (const b of dto.bins ?? []) {
        const shelf = shelves.get(String(b.shelf_id));
        const rack = racks.get(String(b.rack_id ?? shelf?.rack_id));
        levels.push({
          kind: 'bin',
          id: String(b.id),
          warehouseSourceId: rack?.warehouse_id,
          parts: {
            rackCode: rack?.rackCode,
            shelfCode: shelf?.shelfCode,
            binCode: b.binCode,
          },
          description: b.description,
          active: b.isActive ?? true,
        });
      }
      for (const lvl of levels) {
        const warehouseId = lvl.warehouseSourceId
          ? whBySourceId.get(lvl.warehouseSourceId)
          : undefined;
        if (!warehouseId) {
          report.skipped.push({
            kind: lvl.kind,
            id: lvl.id,
            reason: 'Its warehouse is not in the file',
          });
          continue;
        }
        const res = await this.upsertLocation(
          em,
          scope,
          dto.source,
          warehouseId,
          `${lvl.kind}:${lvl.id}`,
          lvl.parts,
          lvl.active,
        );
        if (!res) {
          report.skipped.push({
            kind: lvl.kind,
            id: lvl.id,
            reason: 'Missing rack/shelf/bin code',
          });
          continue;
        }
        report.locations[res.outcome]++;
      }
      return report;
    });
  }

  private async upsertWarehouse(
    em: EntityManager,
    scope: StockScope,
    source: string,
    w: {
      externalId: string;
      code: string;
      name: string;
      address: string | null;
      active: boolean;
    },
  ): Promise<{
    id: string;
    outcome: 'created' | 'linked' | 'updated' | 'unchanged';
  } | null> {
    const org = scope.organizationId;
    const code = w.code.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(code)) return null;
    const name = w.name.trim().slice(0, 120) || code;
    const [byExt] = await em.query(
      `SELECT id, code, name, active FROM warehouses WHERE organization_id = $1 AND external_source = $2 AND external_id = $3`,
      [org, source, w.externalId],
    );
    if (byExt) {
      this.access.assertWarehouse(scope, byExt.id);
      if (byExt.name === name) return { id: byExt.id, outcome: 'unchanged' };
      await em.query(
        `UPDATE warehouses SET name = $2, updated_at = now() WHERE id = $1`,
        [byExt.id, name],
      );
      return { id: byExt.id, outcome: 'updated' };
    }
    const [byCode] = await em.query(
      `SELECT id, external_id FROM warehouses WHERE organization_id = $1 AND code = $2`,
      [org, code],
    );
    if (byCode) {
      this.access.assertWarehouse(scope, byCode.id);
      // Same code already tied to another source id: it is still the same site, use it as is.
      if (byCode.external_id) return { id: byCode.id, outcome: 'unchanged' };
      await em.query(
        `UPDATE warehouses SET external_source = $2, external_id = $3, updated_at = now() WHERE id = $1`,
        [byCode.id, source, w.externalId],
      );
      return { id: byCode.id, outcome: 'linked' };
    }
    // Restricted users can only work inside their own warehouses; a new one is outside that set.
    if (scope.warehouseIds)
      throw new BadRequestException(
        `You cannot create warehouse ${code}: your access is limited to specific warehouses`,
      );
    const [row] = await em.query(
      `INSERT INTO warehouses (organization_id, code, name, type, address, is_default, is_sellable, active, external_source, external_id)
       VALUES ($1,$2,$3,'owned',$4,false,true,$5,$6,$7) RETURNING id`,
      [
        org,
        code,
        name,
        w.address ? { raw: w.address.slice(0, 500) } : null,
        w.active,
        source,
        w.externalId,
      ],
    );
    return { id: row.id, outcome: 'created' };
  }

  private async upsertLocation(
    em: EntityManager,
    scope: StockScope,
    source: string,
    warehouseId: string,
    externalId: string,
    parts: LocationParts,
    active = true,
  ): Promise<{
    id: string;
    outcome: 'created' | 'linked' | 'updated' | 'unchanged';
  } | null> {
    const code = locationCodeFor(parts);
    if (!code) return null;
    const rack = clean(parts.rackCode)?.toUpperCase().slice(0, 20) ?? null;
    const shelf = clean(parts.shelfCode)?.toUpperCase().slice(0, 20) ?? null;
    const bin = clean(parts.binCode)?.toUpperCase().slice(0, 20) ?? null;
    const [byExt] = await em.query(
      `SELECT id, code FROM warehouse_locations WHERE warehouse_id = $1 AND external_source = $2 AND external_id = $3`,
      [warehouseId, source, externalId],
    );
    if (byExt) {
      if (byExt.code === code) return { id: byExt.id, outcome: 'unchanged' };
      const [clash] = await em.query(
        `SELECT 1 FROM warehouse_locations WHERE warehouse_id = $1 AND code = $2 AND id <> $3`,
        [warehouseId, code, byExt.id],
      );
      if (clash) return { id: byExt.id, outcome: 'unchanged' };
      await em.query(
        `UPDATE warehouse_locations SET code = $2, rack = $3, shelf = $4, bin = $5, barcode = $2, updated_at = now() WHERE id = $1`,
        [byExt.id, code, rack, shelf, bin],
      );
      return { id: byExt.id, outcome: 'updated' };
    }
    const [byCode] = await em.query(
      `SELECT id, external_id FROM warehouse_locations WHERE warehouse_id = $1 AND code = $2`,
      [warehouseId, code],
    );
    if (byCode) {
      if (!byCode.external_id)
        await em.query(
          `UPDATE warehouse_locations SET external_source = $2, external_id = $3, updated_at = now() WHERE id = $1`,
          [byCode.id, source, externalId],
        );
      return {
        id: byCode.id,
        outcome: byCode.external_id ? 'unchanged' : 'linked',
      };
    }
    const [row] = await em.query(
      `INSERT INTO warehouse_locations (organization_id, warehouse_id, code, rack, shelf, bin, barcode, type, is_pickable, active,
                                        external_source, external_id)
       VALUES ($1,$2,$3,$4,$5,$6,$3,'storage',true,$7,$8,$9) RETURNING id`,
      [
        scope.organizationId,
        warehouseId,
        code,
        rack,
        shelf,
        bin,
        active,
        source,
        externalId,
      ],
    );
    return { id: row.id, outcome: 'created' };
  }

  /* ── Import: SKU → location rows ────────────────────────────────── */

  async importRows(
    scope: StockScope,
    dto: ImportLocationRowsDto,
  ): Promise<RowsImportReport> {
    return this.runImport(dto.dryRun ?? true, (em) =>
      this.importRowsIn(em, scope, dto),
    );
  }

  private async importRowsIn(
    em: EntityManager,
    scope: StockScope,
    dto: Omit<ImportLocationRowsDto, 'source'> & {
      source: LocationImportSource | typeof SHEET_SOURCE;
    },
  ): Promise<RowsImportReport> {
    const dryRun = dto.dryRun ?? true;
    const source = dto.source;
    const org = scope.organizationId;
    const report: RowsImportReport = {
      dryRun,
      source,
      rows: dto.rows.length,
      created: 0,
      moved: 0,
      updated: 0,
      unchanged: 0,
      keptOmniEdits: 0,
      skipped: 0,
      warehousesCreated: 0,
      locationsCreated: 0,
      knownInOmni: 0,
      byWarehouse: {},
      problems: [],
      unknownSkuSamples: [],
    };
    const problem = (sku: string, reason: string) => {
      report.skipped++;
      if (report.problems.length < 50) report.problems.push({ sku, reason });
    };

    // 1. Resolve every distinct warehouse and bin the batch points at.
    const whCache = new Map<string, string | null>();
    const locCache = new Map<string, string | null>();
    const resolveWarehouse = async (
      r: ImportLocationRowDto,
    ): Promise<string | null> => {
      const ext = clean(r.warehouseId);
      const code = clean(r.warehouseCode);
      const key = `${ext ?? ''}|${code ?? ''}`;
      if (whCache.has(key)) return whCache.get(key)!;
      let id: string | null = null;
      if (ext || code) {
        const [hit] = await em.query(
          `SELECT id FROM warehouses WHERE organization_id = $1
                AND ((external_source = $2 AND external_id = $3) OR ($3 IS NULL AND code = upper($4)))
              ORDER BY (external_id = $3) DESC NULLS LAST LIMIT 1`,
          [org, source, ext, code],
        );
        id = hit?.id ?? null;
        if (!id && code) {
          const res = await this.upsertWarehouse(em, scope, source, {
            externalId: ext ?? `code:${code.toUpperCase()}`,
            code,
            name: clean(r.warehouseName) ?? code,
            address: null,
            active: true,
          });
          id = res?.id ?? null;
          if (res?.outcome === 'created') report.warehousesCreated++;
        }
      }
      if (id) this.access.assertWarehouse(scope, id);
      whCache.set(key, id);
      return id;
    };
    const resolveLocation = async (
      warehouseId: string,
      r: ImportLocationRowDto,
    ): Promise<string | null> => {
      const ext = locationExternalId(r);
      const parts = {
        rackCode: r.rackCode,
        shelfCode: r.shelfCode,
        binCode: r.binCode,
      };
      if (!ext && !locationCodeFor(parts)) return null;
      const key = `${warehouseId}|${ext ?? ''}|${locationCodeFor(parts) ?? ''}`;
      if (locCache.has(key)) return locCache.get(key)!;
      const res = await this.upsertLocation(
        em,
        scope,
        source,
        warehouseId,
        ext ?? `code:${locationCodeFor(parts)}`,
        parts,
      );
      if (res?.outcome === 'created') report.locationsCreated++;
      locCache.set(key, res?.id ?? null);
      return res?.id ?? null;
    };

    type Prepared = {
      externalId: string;
      sku: string;
      parentSku: string | null;
      title: string | null;
      warehouseId: string;
      warehouseLabel: string;
      locationId: string | null;
      batchNo: string | null;
      quantity: number | null;
    };
    const prepared: Prepared[] = [];
    const seen = new Set<string>();
    for (const r of dto.rows) {
      const sku = normalizeSku(r.warehouseSku) || normalizeSku(r.parentSku);
      if (!sku) {
        problem('(blank)', 'No SKU');
        continue;
      }
      const warehouseId = await resolveWarehouse(r);
      if (!warehouseId) {
        problem(sku, 'No warehouse on the row');
        continue;
      }
      const externalId =
        clean(r.mappingId) ??
        `${sku.toUpperCase()}@${clean(r.warehouseId) ?? clean(r.warehouseCode)}`;
      if (seen.has(externalId)) {
        problem(sku, `Duplicate row ${externalId} in this batch`);
        continue;
      }
      seen.add(externalId);
      const parentSku = normalizeSku(r.parentSku);
      prepared.push({
        externalId,
        sku: sku.slice(0, 160),
        parentSku:
          parentSku && parentSku.toUpperCase() !== sku.toUpperCase()
            ? parentSku.slice(0, 160)
            : null,
        title: clean(r.title)?.slice(0, 1000) ?? null,
        warehouseId,
        warehouseLabel: clean(r.warehouseCode)?.toUpperCase() ?? warehouseId,
        locationId: await resolveLocation(warehouseId, r),
        batchNo: clean(r.batchNo),
        quantity: r.quantity ?? null,
      });
    }
    for (const p of prepared)
      report.byWarehouse[p.warehouseLabel] =
        (report.byWarehouse[p.warehouseLabel] ?? 0) + 1;

    // 2. Compare with what is stored.
    type ExistingRow = {
      id: string;
      external_id: string;
      warehouse_id: string;
      location_id: string | null;
      batch_no: string | null;
      source_quantity: number | null;
      title: string | null;
      parent_sku: string | null;
      sku: string;
      edited_in_omni_at: Date | null;
      needs_push: boolean;
    };
    const existing = await em.query<ExistingRow[]>(
      `SELECT id, external_id, warehouse_id, location_id, batch_no, source_quantity, title, parent_sku, sku,
                edited_in_omni_at, needs_push
           FROM item_locations WHERE organization_id = $1 AND source = $2 AND external_id = ANY($3::text[])
           FOR UPDATE`,
      [org, source, prepared.map((p) => p.externalId)],
    );
    const byExt = new Map(existing.map((e) => [e.external_id, e]));
    const inserts: Prepared[] = [];
    const updates: Array<
      Prepared & {
        id: string;
        moveLocation: boolean;
        from: {
          warehouseId: string;
          locationId: string | null;
          batchNo: string | null;
        };
      }
    > = [];
    const touchOnly: string[] = [];
    for (const p of prepared) {
      const e = byExt.get(p.externalId);
      if (!e) {
        inserts.push(p);
        continue;
      }
      const locationDiffers =
        e.warehouse_id !== p.warehouseId ||
        e.location_id !== p.locationId ||
        e.batch_no !== p.batchNo;
      const dataDiffers =
        e.source_quantity !== p.quantity ||
        e.title !== p.title ||
        e.parent_sku !== p.parentSku ||
        e.sku !== p.sku;
      const protectedEdit = !!e.edited_in_omni_at && !dto.overwriteOmniEdits;
      if (locationDiffers && protectedEdit) report.keptOmniEdits++;
      const moveLocation = locationDiffers && !protectedEdit;
      if (!moveLocation && !dataDiffers) {
        report.unchanged++;
        touchOnly.push(e.id);
        continue;
      }
      if (
        moveLocation &&
        (e.warehouse_id !== p.warehouseId || e.location_id !== p.locationId)
      )
        report.moved++;
      else report.updated++;
      updates.push({
        ...p,
        id: e.id,
        moveLocation,
        from: {
          warehouseId: e.warehouse_id,
          locationId: e.location_id,
          batchNo: e.batch_no,
        },
      });
    }
    report.created = inserts.length;

    // 3. Write (inside the transaction; rolled back for a dry run).
    if (inserts.length) {
      const created = await em.query(
        `INSERT INTO item_locations (organization_id, sku, parent_sku, title, warehouse_id, location_id, batch_no,
                                       source_quantity, source, external_id, external_synced_at, updated_by)
           SELECT $1, r.sku, r.parent_sku, r.title, r.warehouse_id, r.location_id, r.batch_no, r.quantity, $2, r.external_id, now(), $4
             FROM json_to_recordset($3::json) AS r(sku text, parent_sku text, title text, warehouse_id uuid, location_id uuid,
                                                  batch_no text, quantity int, external_id text)
           RETURNING id, warehouse_id, location_id, batch_no`,
        [
          org,
          source,
          JSON.stringify(
            inserts.map((p) => ({
              sku: p.sku,
              parent_sku: p.parentSku,
              title: p.title,
              warehouse_id: p.warehouseId,
              location_id: p.locationId,
              batch_no: p.batchNo,
              quantity: p.quantity,
              external_id: p.externalId,
            })),
          ),
          scope.userId,
        ],
      );
      await em.query(
        `INSERT INTO item_location_events (organization_id, item_location_id, event_type, to_warehouse_id, to_location_id,
                                             to_batch_no, source, actor_user_id)
           SELECT $1, r.id, 'imported', r.warehouse_id, r.location_id, r.batch_no, $2, $4
             FROM json_to_recordset($3::json) AS r(id uuid, warehouse_id uuid, location_id uuid, batch_no text)`,
        [org, source, JSON.stringify(created), scope.userId],
      );
    }
    if (updates.length) {
      await em.query(
        `UPDATE item_locations il
              SET sku = r.sku, parent_sku = r.parent_sku, title = r.title, source_quantity = r.quantity,
                  warehouse_id = CASE WHEN r.move THEN r.warehouse_id ELSE il.warehouse_id END,
                  location_id = CASE WHEN r.move THEN r.location_id ELSE il.location_id END,
                  batch_no = CASE WHEN r.move THEN r.batch_no ELSE il.batch_no END,
                  edited_in_omni_at = CASE WHEN r.move THEN NULL ELSE il.edited_in_omni_at END,
                  needs_push = CASE WHEN r.move THEN false ELSE il.needs_push END,
                  external_synced_at = now(), updated_at = now()
             FROM json_to_recordset($2::json) AS r(id uuid, sku text, parent_sku text, title text, quantity int,
                                                  warehouse_id uuid, location_id uuid, batch_no text, move boolean)
            WHERE il.id = r.id AND il.organization_id = $1`,
        [
          org,
          JSON.stringify(
            updates.map((u) => ({
              id: u.id,
              sku: u.sku,
              parent_sku: u.parentSku,
              title: u.title,
              quantity: u.quantity,
              warehouse_id: u.warehouseId,
              location_id: u.locationId,
              batch_no: u.batchNo,
              move: u.moveLocation,
            })),
          ),
        ],
      );
      const moves = updates.filter((u) => u.moveLocation);
      if (moves.length)
        await em.query(
          `INSERT INTO item_location_events (organization_id, item_location_id, event_type, from_warehouse_id, from_location_id,
                                               to_warehouse_id, to_location_id, from_batch_no, to_batch_no, source, actor_user_id)
             SELECT $1, r.id, 'imported', r.from_wh, r.from_loc, r.to_wh, r.to_loc, r.from_batch, r.to_batch, $2, $4
               FROM json_to_recordset($3::json) AS r(id uuid, from_wh uuid, from_loc uuid, to_wh uuid, to_loc uuid,
                                                    from_batch text, to_batch text)`,
          [
            org,
            source,
            JSON.stringify(
              moves.map((u) => ({
                id: u.id,
                from_wh: u.from.warehouseId,
                from_loc: u.from.locationId,
                to_wh: u.warehouseId,
                to_loc: u.locationId,
                from_batch: u.from.batchNo,
                to_batch: u.batchNo,
              })),
            ),
            scope.userId,
          ],
        );
    }
    if (touchOnly.length)
      await em.query(
        `UPDATE item_locations SET external_synced_at = now() WHERE id = ANY($1::uuid[])`,
        [touchOnly],
      );

    // 4. How many of these SKUs Omni Core already knows (catalogue, PIM, listings, stock).
    const keys = [
      ...new Set(
        prepared
          .flatMap((p) => [p.sku, p.parentSku])
          .filter((s): s is string => !!s)
          .map((s) => s.toLowerCase()),
      ),
    ];
    const known = new Set(
      (
        await em.query(
          `SELECT lower(sku) k FROM catalog_products WHERE lower(sku) = ANY($2::text[]) AND (organization_id = $1 OR organization_id IS NULL)
           UNION SELECT lower("customLabelSku") FROM listing_records WHERE lower("customLabelSku") = ANY($2::text[]) AND (organization_id = $1 OR organization_id IS NULL)
           UNION SELECT lower(sku) FROM inventory_items WHERE organization_id = $1 AND lower(sku) = ANY($2::text[])
           ${(await this.hasTable(em, 'pim_products')) ? 'UNION SELECT lower(sku) FROM pim_products WHERE lower(sku) = ANY($2::text[])' : ''}`,
          [org, keys],
        )
      ).map((r) => r.k),
    );
    for (const p of prepared) {
      if (
        known.has(p.sku.toLowerCase()) ||
        (p.parentSku && known.has(p.parentSku.toLowerCase()))
      )
        report.knownInOmni++;
      else if (report.unknownSkuSamples.length < 20)
        report.unknownSkuSamples.push(p.sku);
    }
    return report;
  }

  /* ── Import: a warehouse's own stock sheet ──────────────────────── */

  /**
   * What a warehouse holds and in which box, from its own sheet. Rows are matched to
   * the catalogue's spelling of the SKU, so orders find them. A second import of the
   * same warehouse updates the same rows. Never changes a listing or stock quantity.
   */
  async importSheet(
    scope: StockScope,
    dto: ImportWarehouseSheetDto,
  ): Promise<SheetImportReport> {
    if (!dto.warehouseId === !dto.newWarehouse)
      throw new BadRequestException(
        'Choose the warehouse of the sheet, or name a new one',
      );
    const org = scope.organizationId;
    const dryRun = dto.dryRun ?? true;
    return this.runImport(dryRun, async (em) => {
      const warehouse = await this.sheetWarehouse(em, scope, dto);
      // Two people importing the same sheet at once would add every row twice.
      await em.query(`SELECT 1 FROM warehouses WHERE id = $1 FOR UPDATE`, [
        warehouse.id,
      ]);
      const problems: RowsImportReport['problems'] = [];
      const rows = new Map<string, SheetRowDto>();
      for (const r of dto.rows) {
        const key = skuKey(r.sku);
        const first = rows.get(key);
        if (!key || key.length > 46)
          problems.push({ sku: r.sku, reason: 'This is not a SKU' });
        else if (!first) rows.set(key, r);
        else
          problems.push({
            sku: r.sku,
            reason: `Listed twice: ${boxCode(first.box) ?? 'no box'} and ${boxCode(r.box) ?? 'no box'}. The first one is used.`,
          });
      }

      const known = await this.catalogueSpelling(em, org, [...rows.keys()]);
      const prefix = `${warehouse.id.replace(/-/g, '')}:`;
      const respelled: SheetImportReport['respelled'] = {
        count: 0,
        samples: [],
      };
      // A sheet may write an item another way than last time: it is still the same row.
      const stored: Array<{ external_id: string; sku_key: string }> =
        await em.query(
          `SELECT external_id, sku_key FROM item_locations
            WHERE organization_id = $1 AND source = '${SHEET_SOURCE}' AND external_id LIKE $2`,
          [org, `${prefix}%`],
        );
      const storedAs = new Map(stored.map((r) => [r.sku_key, r.external_id]));
      const taken = new Map<string, string>();
      const mapped: ImportLocationRowDto[] = [];
      for (const [key, r] of rows) {
        const hit = known.get(key);
        const sku = hit?.sku ?? normalizeSku(r.sku);
        const twin = taken.get(sku.toUpperCase());
        if (twin) {
          problems.push({
            sku: r.sku,
            reason: `The same catalogue item as ${twin} on this sheet. The first one is used.`,
          });
          continue;
        }
        taken.set(sku.toUpperCase(), r.sku);
        if (sku.toUpperCase() !== normalizeSku(r.sku).toUpperCase()) {
          respelled.count++;
          if (respelled.samples.length < 20)
            respelled.samples.push({ sheet: r.sku.trim(), sku });
        }
        mapped.push({
          parentSku: sku,
          title: hit?.title ?? null,
          mappingId: storedAs.get(skuKey(sku)) ?? prefix + key,
          quantity: r.quantity ?? 1,
          warehouseCode: warehouse.code,
          binCode: boxCode(r.box),
        });
      }
      const report = await this.importRowsIn(em, scope, {
        source: SHEET_SOURCE,
        dryRun,
        overwriteOmniEdits: dto.overwriteOmniEdits,
        rows: mapped,
      });
      report.rows = dto.rows.length;
      report.skipped += problems.length;
      report.problems = [...problems, ...report.problems].slice(0, 50);

      const ids = mapped.map((m) => m.mappingId);
      if (dto.salesFrom)
        // Never back in time: "back in stock" may have set a later moment.
        await em.query(
          `UPDATE item_locations SET sales_from = GREATEST(sales_from, $3::timestamptz)
            WHERE organization_id = $1 AND source = '${SHEET_SOURCE}' AND external_id = ANY($2::text[])`,
          [org, ids, dto.salesFrom],
        );

      const missing: Array<{ id: string; sku: string }> = await em.query(
        `SELECT id, sku FROM item_locations
          WHERE organization_id = $1 AND source = '${SHEET_SOURCE}' AND source_quantity > 0
            AND external_id LIKE $2 AND external_id <> ALL($3::text[])
          ORDER BY sku`,
        [org, `${prefix}%`, ids],
      );
      if (missing.length && dto.removeMissing) {
        const gone = missing.map((m) => m.id);
        await em.query(
          `UPDATE item_locations SET source_quantity = 0, updated_at = now() WHERE id = ANY($1::uuid[])`,
          [gone],
        );
        await em.query(
          `INSERT INTO item_location_events (organization_id, item_location_id, event_type, from_warehouse_id, from_location_id,
                                             to_warehouse_id, to_location_id, source, note, actor_user_id)
           SELECT organization_id, id, 'updated', warehouse_id, location_id, warehouse_id, location_id, '${SHEET_SOURCE}',
                  'No longer on the warehouse sheet', $2
             FROM item_locations WHERE id = ANY($1::uuid[])`,
          [gone, scope.userId],
        );
      }

      // The table may have been empty a moment ago. Without fresh statistics the
      // query below, and the page afterwards, take a plan that needs 12 s for 5,000 rows.
      await em.query(`ANALYZE item_locations`);
      const states: Array<{ state: string; n: number }> = await em.query(
        `WITH ${LOCATION_STATE_SQL}
         SELECT st.state, count(*)::int AS n FROM item_locations il JOIN st ON st.id = il.id
          WHERE il.organization_id = $1 AND il.warehouse_id = $2 GROUP BY 1`,
        [org, warehouse.id],
      );
      return {
        ...report,
        warehouse,
        respelled,
        missing: {
          count: missing.length,
          removed: !!dto.removeMissing,
          samples: missing.slice(0, 20).map((m) => m.sku),
        },
        states: Object.fromEntries(states.map((s) => [s.state, s.n])),
      };
    });
  }

  private async sheetWarehouse(
    em: EntityManager,
    scope: StockScope,
    dto: ImportWarehouseSheetDto,
  ): Promise<SheetImportReport['warehouse']> {
    if (dto.warehouseId) {
      await this.assertTarget(em, scope, dto.warehouseId, null);
      const [w] = await em.query(
        `SELECT id, code, name FROM warehouses WHERE id = $1`,
        [dto.warehouseId],
      );
      return { ...w, created: false };
    }
    const code = dto.newWarehouse!.code.toUpperCase();
    const [taken] = await em.query(
      `SELECT name FROM warehouses WHERE organization_id = $1 AND code = $2`,
      [scope.organizationId, code],
    );
    if (taken)
      throw new BadRequestException(
        `There is already a warehouse with the code ${code} (${taken.name}). Choose it from the list or use another code.`,
      );
    const made = await this.upsertWarehouse(em, scope, SHEET_SOURCE, {
      externalId: `code:${code}`,
      code,
      name: dto.newWarehouse!.name,
      address: null,
      active: true,
    });
    return {
      id: made!.id,
      code,
      name: dto.newWarehouse!.name.trim() || code,
      created: true,
    };
  }

  /**
   * The catalogue item behind each SKU key of a sheet: the same SKU whatever its
   * spaces and signs, or else the only item that adds the -SU / -SA ending the
   * warehouse leaves out.
   */
  private async catalogueSpelling(
    em: EntityManager,
    org: string,
    keys: string[],
  ): Promise<Map<string, { sku: string; title: string | null }>> {
    const found: Array<{ sku: string; title: string | null; key: string }> =
      await em.query(
        `WITH c AS MATERIALIZED (
           SELECT sku, title, ${skuKeySql('sku')} AS key FROM catalog_products
            WHERE organization_id = $1 AND sku IS NOT NULL)
         SELECT * FROM c WHERE key = ANY($2::text[]) OR regexp_replace(key, '-(SU|SA)$', '') = ANY($2::text[])
          ORDER BY length(sku), sku`,
        [org, keys],
      );
    const out = new Map<string, { sku: string; title: string | null }>();
    const longer = new Map<string, typeof found>();
    // Of two spellings of one item the shorter comes first: the one without spaces.
    for (const f of found) {
      if (!out.has(f.key)) out.set(f.key, f);
      const base = f.key.replace(/-(SU|SA)$/, '');
      if (base !== f.key) longer.set(base, [...(longer.get(base) ?? []), f]);
    }
    for (const [base, items] of longer)
      if (!out.has(base) && new Set(items.map((i) => i.key)).size === 1)
        out.set(base, items[0]);
    return out;
  }

  private tableCache = new Map<string, boolean>();
  private async hasTable(em: EntityManager, name: string): Promise<boolean> {
    if (!this.tableCache.has(name)) {
      const [row] = await em.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [
        name,
      ]);
      this.tableCache.set(name, !!row?.ok);
    }
    return this.tableCache.get(name)!;
  }

  /** Runs `work` in a transaction; a dry run returns the report and rolls everything back. */
  private async runImport<T>(
    dryRun: boolean,
    work: (em: EntityManager) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.transaction('READ COMMITTED', async (em) => {
        await em.query(`SET LOCAL statement_timeout = '120s'`);
        const report = await work(em);
        if (dryRun) throw new DryRunRollback(report);
        return report;
      });
    } catch (err) {
      if (err instanceof DryRunRollback) return err.report as T;
      throw err;
    }
  }
}
