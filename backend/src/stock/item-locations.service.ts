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
import { StockAccessService, StockScope } from './stock-access.service.js';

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
  source: LocationImportSource;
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
    SELECT il.id, il.sku, il.parent_sku AS "parentSku", il.title,
           il.warehouse_id AS "warehouseId", w.code AS "warehouseCode", w.name AS "warehouseName",
           il.location_id AS "locationId", l.code AS "locationCode",
           l.rack, l.shelf, l.bin,
           il.batch_no AS "batchNo", il.source_quantity AS "sourceQuantity",
           il.source, il.external_id AS "externalId", il.external_synced_at AS "externalSyncedAt",
           il.edited_in_omni_at AS "editedInOmniAt", il.needs_push AS "needsPush", il.note,
           u.email AS "updatedByEmail", il.created_at AS "createdAt", il.updated_at AS "updatedAt"
      FROM item_locations il
      JOIN warehouses w ON w.id = il.warehouse_id
      LEFT JOIN warehouse_locations l ON l.id = il.location_id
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
      `SELECT count(*)::int total FROM item_locations il
         LEFT JOIN warehouse_locations l ON l.id = il.location_id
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
      `SELECT w.id AS "warehouseId", w.code, w.name, count(*)::int AS skus,
              count(*) FILTER (WHERE il.location_id IS NOT NULL)::int AS binned
         FROM item_locations il JOIN warehouses w ON w.id = il.warehouse_id
        WHERE il.organization_id = $1 AND ${filter}
        GROUP BY w.id ORDER BY count(*) DESC`,
      params,
    );
    const [totals] = await this.db.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE il.location_id IS NULL)::int AS unbinned,
              count(*) FILTER (WHERE il.needs_push)::int AS "needsPush",
              count(*) FILTER (WHERE il.source = 'sellerpundit')::int AS "fromSellerPundit",
              max(il.external_synced_at) AS "lastImportAt"
         FROM item_locations il
        WHERE il.organization_id = $1 AND ${filter}`,
      params,
    );
    return { ...totals, byWarehouse };
  }

  /** Locations for a set of SKUs, matched case-insensitively on the stock label or the parent SKU. */
  async bySkus(scope: StockScope, rawSkus: string[]) {
    const skus = [
      ...new Set(
        rawSkus.map((s) => normalizeSku(s).toUpperCase()).filter(Boolean),
      ),
    ].slice(0, 500);
    if (!skus.length) return { locations: {} };
    const params: unknown[] = [scope.organizationId, skus];
    const filter = this.access.warehouseFilter(
      scope,
      'il.warehouse_id',
      params,
    );
    const rows = await this.db.query(
      `${ItemLocationsService.SELECT}
        WHERE il.organization_id = $1 AND ${filter}
          AND (upper(il.sku) = ANY($2::text[]) OR upper(il.parent_sku) = ANY($2::text[]))
        ORDER BY il.sku, w.code
        LIMIT 2000`,
      params,
    );
    const out: Record<string, unknown[]> = {};
    for (const key of skus) out[key] = [];
    for (const r of rows) {
      for (const key of new Set([
        r.sku.toUpperCase(),
        r.parentSku?.toUpperCase(),
      ])) {
        if (key && out[key]) out[key].push(r);
      }
    }
    return { locations: out };
  }

  async get(scope: StockScope, id: string) {
    const params: unknown[] = [id, scope.organizationId];
    const [row] = await this.db.query(
      `${ItemLocationsService.SELECT} WHERE il.id = $1 AND il.organization_id = $2`,
      params,
    );
    if (!row) throw new NotFoundException('Item location not found');
    this.access.assertWarehouse(scope, row.warehouseId);
    return row;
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
                                     source, note, updated_by, edited_in_omni_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'omni',$8,$9, now()) RETURNING id`,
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
      if (!moved && batchNo === cur.batch_no && note === cur.note) return;
      if (moved) await this.assertTarget(em, scope, warehouseId, locationId);

      await em.query(
        `UPDATE item_locations
            SET warehouse_id = $2, location_id = $3, batch_no = $4, note = $5,
                edited_in_omni_at = now(), needs_push = (source <> 'omni'),
                updated_by = $6, updated_at = now()
          WHERE id = $1`,
        [id, warehouseId, locationId, batchNo, note, scope.userId],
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
          dto.note !== undefined ? clean(dto.note) : null,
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
    const dryRun = dto.dryRun ?? true;
    const source = dto.source;
    return this.runImport(dryRun, async (em) => {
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
    });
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
