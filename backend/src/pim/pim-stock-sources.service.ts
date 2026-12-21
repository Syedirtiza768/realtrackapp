import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { PimAssignStockDto } from './pim.dto.js';
import { PimService } from './pim.service.js';

export interface StockVendorRow {
  id: number;
  name: string;
  products: number;
}

export interface StockSourceRow {
  id: number;
  name: string;
  locked: boolean;
  products: number;
  /** Products of this source that have no vendor yet. */
  noVendor: number;
  vendors: StockVendorRow[];
}

/** Longest names the columns hold (pim_stock_sources.name, pim_products.stock_vendor). */
export const SOURCE_NAME_MAX = 40;
export const VENDOR_NAME_MAX = 120;

/** A trimmed name with inner whitespace collapsed; throws when empty or too long. */
export function cleanStockName(value: unknown, max: number, what: string) {
  const name =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name) throw new BadRequestException(`Enter a ${what} name.`);
  if (name.length > max)
    throw new BadRequestException(
      `A ${what} name has at most ${max} characters.`,
    );
  if (name === '(none)')
    throw new BadRequestException(`"(none)" is reserved; pick another name.`);
  if (/[\u0000-\u001f]/.test(name))
    throw new BadRequestException(
      `A ${what} name cannot hold control characters.`,
    );
  return name;
}

/** A unique-index violation (two staff adding the same name at once) is a 409, not a 500. */
async function uniqueAsConflict<T>(
  run: () => Promise<T>,
  message: string,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if ((error as { code?: string }).code === '23505')
      throw new ConflictException(message);
    throw error;
  }
}

/**
 * The Source picker's sources and the vendors under each ("which new vendor,
 * which used vendor"), editable in the app, and the assignment of both to
 * products. Products store the NAME in `stock_source` / `stock_vendor`, so
 * renaming rewrites them in one transaction. The seeded sources are locked
 * because the daily catalogue sync writes their names.
 */
@Injectable()
export class PimStockSourcesService {
  private readonly logger = new Logger(PimStockSourcesService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly pim: PimService,
  ) {}

  /** Every source with its vendors and product counts (0 where empty). */
  async list(): Promise<StockSourceRow[]> {
    const [sources, vendors, counts] = await Promise.all([
      this.db.query<Array<{ id: number; name: string; locked: boolean }>>(
        `SELECT id, name, locked FROM pim_stock_sources ORDER BY sort_order, lower(name)`,
      ),
      this.db.query<Array<{ id: number; source_id: number; name: string }>>(
        `SELECT id, source_id, name FROM pim_stock_vendors ORDER BY lower(name)`,
      ),
      this.db.query<
        Array<{ source: string; vendor: string | null; n: number }>
      >(
        `SELECT stock_source AS source, stock_vendor AS vendor, count(*)::int AS n
         FROM pim_products WHERE stock_source IS NOT NULL
         GROUP BY stock_source, stock_vendor`,
      ),
    ]);
    const bySource = new Map<string, { total: number; noVendor: number }>();
    const byVendor = new Map<string, number>();
    for (const c of counts) {
      const s = bySource.get(c.source) ?? { total: 0, noVendor: 0 };
      s.total += c.n;
      if (c.vendor === null) s.noVendor += c.n;
      else byVendor.set(`${c.source}\u0000${c.vendor}`, c.n);
      bySource.set(c.source, s);
    }
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      locked: s.locked,
      products: bySource.get(s.name)?.total ?? 0,
      noVendor: bySource.get(s.name)?.noVendor ?? 0,
      vendors: vendors
        .filter((v) => v.source_id === s.id)
        .map((v) => ({
          id: v.id,
          name: v.name,
          products: byVendor.get(`${s.name}\u0000${v.name}`) ?? 0,
        })),
    }));
  }

  async createSource(rawName: string) {
    const name = cleanStockName(rawName, SOURCE_NAME_MAX, 'source');
    const exists = await this.db.query(
      `SELECT 1 FROM pim_stock_sources WHERE lower(name) = lower($1)`,
      [name],
    );
    if (exists.length)
      throw new ConflictException(`The source "${name}" already exists.`);
    const [row] = await uniqueAsConflict(
      () =>
        this.db.query<Array<{ id: number }>>(
          `INSERT INTO pim_stock_sources (name, sort_order)
           VALUES ($1, coalesce((SELECT max(sort_order) FROM pim_stock_sources), 0) + 10)
           RETURNING id`,
          [name],
        ),
      `The source "${name}" already exists.`,
    );
    this.logger.log(`PIM source "${name}" created`);
    return { id: row.id, name };
  }

  async renameSource(id: number, rawName: string) {
    const name = cleanStockName(rawName, SOURCE_NAME_MAX, 'source');
    return uniqueAsConflict(
      () =>
        this.db.transaction(async (m) => {
          const [source] = await m.query<
            Array<{ name: string; locked: boolean }>
          >(
            `SELECT name, locked FROM pim_stock_sources WHERE id = $1 FOR UPDATE`,
            [id],
          );
          if (!source) throw new NotFoundException('Source not found.');
          if (source.locked)
            throw new BadRequestException(
              `"${source.name}" is built in (the daily catalogue sync uses its name) and cannot be renamed.`,
            );
          if (source.name === name) return { id, name, products: 0 };
          const clash = await m.query(
            `SELECT 1 FROM pim_stock_sources WHERE lower(name) = lower($1) AND id <> $2`,
            [name, id],
          );
          if (clash.length)
            throw new ConflictException(`The source "${name}" already exists.`);
          await m.query(
            `UPDATE pim_stock_sources SET name = $1 WHERE id = $2`,
            [name, id],
          );
          const [moved] = await m.query<Array<{ n: number }>>(
            `WITH u AS (UPDATE pim_products SET stock_source = $1 WHERE stock_source = $2 RETURNING 1)
         SELECT count(*)::int AS n FROM u`,
            [name, source.name],
          );
          this.pim.clearCaches();
          this.logger.log(`PIM source "${source.name}" renamed to "${name}"`);
          return { id, name, products: moved.n };
        }),
      'That name is already taken.',
    );
  }

  async deleteSource(id: number) {
    return this.db.transaction(async (m) => {
      const [source] = await m.query<Array<{ name: string; locked: boolean }>>(
        `SELECT name, locked FROM pim_stock_sources WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!source) throw new NotFoundException('Source not found.');
      if (source.locked)
        throw new BadRequestException(
          `"${source.name}" is built in and cannot be deleted.`,
        );
      const [used] = await m.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pim_products WHERE stock_source = $1`,
        [source.name],
      );
      if (used.n > 0)
        throw new ConflictException(
          `${used.n} products still use "${source.name}". Move them to another source first.`,
        );
      await m.query(`DELETE FROM pim_stock_vendors WHERE source_id = $1`, [id]);
      await m.query(`DELETE FROM pim_stock_sources WHERE id = $1`, [id]);
      this.logger.log(`PIM source "${source.name}" deleted`);
      return { deleted: true };
    });
  }

  async createVendor(sourceId: number, rawName: string) {
    const name = cleanStockName(rawName, VENDOR_NAME_MAX, 'vendor');
    return uniqueAsConflict(
      () =>
        this.db.transaction(async (m) => {
          const [source] = await m.query<Array<{ id: number }>>(
            `SELECT id FROM pim_stock_sources WHERE id = $1`,
            [sourceId],
          );
          if (!source) throw new NotFoundException('Source not found.');
          return this.ensureVendor(m, sourceId, name, true);
        }),
      'That vendor already exists here.',
    );
  }

  async renameVendor(id: number, rawName: string) {
    const name = cleanStockName(rawName, VENDOR_NAME_MAX, 'vendor');
    return uniqueAsConflict(
      () =>
        this.db.transaction(async (m) => {
          const [vendor] = await m.query<
            Array<{ name: string; source_id: number; source: string }>
          >(
            `SELECT v.name, v.source_id, s.name AS source
         FROM pim_stock_vendors v JOIN pim_stock_sources s ON s.id = v.source_id
         WHERE v.id = $1 FOR UPDATE OF v`,
            [id],
          );
          if (!vendor) throw new NotFoundException('Vendor not found.');
          if (vendor.name === name) return { id, name };
          const clash = await m.query(
            `SELECT 1 FROM pim_stock_vendors WHERE source_id = $1 AND lower(name) = lower($2) AND id <> $3`,
            [vendor.source_id, name, id],
          );
          if (clash.length)
            throw new ConflictException(
              `"${vendor.source}" already has a vendor called "${name}".`,
            );
          await m.query(
            `UPDATE pim_stock_vendors SET name = $1 WHERE id = $2`,
            [name, id],
          );
          await m.query(
            `UPDATE pim_products SET stock_vendor = $1 WHERE stock_source = $2 AND stock_vendor = $3`,
            [name, vendor.source, vendor.name],
          );
          this.pim.clearCaches();
          this.logger.log(
            `PIM vendor "${vendor.name}" of "${vendor.source}" renamed to "${name}"`,
          );
          return { id, name };
        }),
      'That vendor name is already taken here.',
    );
  }

  async deleteVendor(id: number) {
    return this.db.transaction(async (m) => {
      const [vendor] = await m.query<Array<{ name: string; source: string }>>(
        `SELECT v.name, s.name AS source
         FROM pim_stock_vendors v JOIN pim_stock_sources s ON s.id = v.source_id
         WHERE v.id = $1 FOR UPDATE OF v`,
        [id],
      );
      if (!vendor) throw new NotFoundException('Vendor not found.');
      const [used] = await m.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pim_products WHERE stock_source = $1 AND stock_vendor = $2`,
        [vendor.source, vendor.name],
      );
      if (used.n > 0)
        throw new ConflictException(
          `${used.n} products still use the vendor "${vendor.name}". Move them first.`,
        );
      await m.query(`DELETE FROM pim_stock_vendors WHERE id = $1`, [id]);
      return { deleted: true };
    });
  }

  /** The vendor row of `name` under the source, created when missing. */
  private async ensureVendor(
    m: EntityManager,
    sourceId: number,
    name: string,
    failIfExists = false,
  ): Promise<{ id: number; name: string }> {
    const [found] = await m.query<Array<{ id: number; name: string }>>(
      `SELECT id, name FROM pim_stock_vendors WHERE source_id = $1 AND lower(name) = lower($2)`,
      [sourceId, name],
    );
    if (found) {
      if (failIfExists)
        throw new ConflictException(
          `The vendor "${found.name}" already exists here.`,
        );
      return found;
    }
    const [row] = await m.query<Array<{ id: number }>>(
      `INSERT INTO pim_stock_vendors (source_id, name) VALUES ($1, $2) RETURNING id`,
      [sourceId, name],
    );
    return { id: row.id, name };
  }

  /**
   * Sets the source and vendor of the ticked products or of everything
   * matching the filters. A new vendor name is created under the source.
   * `source: null` clears both; the daily catalogue sync may then fill the
   * source again by its rule. The sync never overwrites a source that is set
   * and never sets a vendor.
   */
  async assign(dto: PimAssignStockDto) {
    const hasIds = Array.isArray(dto.ids) && dto.ids.length > 0;
    const filters = dto.filters;
    const hasFilters =
      !!filters &&
      Object.values(filters).some((v) => v !== undefined && v !== '');
    if (hasIds === hasFilters)
      throw new BadRequestException(
        'Send either the ticked product ids or the filters, not both and not neither.',
      );
    const sourceInput = dto.source ?? null;
    const vendorInput = (dto.vendor ?? '').trim();
    if (sourceInput === null && vendorInput)
      throw new BadRequestException('Pick a source before a vendor.');
    if (sourceInput === null && dto.source === undefined)
      throw new BadRequestException(
        'Send the source to set, or null to clear it.',
      );

    return uniqueAsConflict(
      () =>
        this.db.transaction(async (m) => {
          let sourceName: string | null = null;
          let vendorName: string | null = null;
          if (sourceInput !== null) {
            const wanted = cleanStockName(
              sourceInput,
              SOURCE_NAME_MAX,
              'source',
            );
            const [source] = await m.query<Array<{ id: number; name: string }>>(
              `SELECT id, name FROM pim_stock_sources WHERE lower(name) = lower($1) FOR SHARE`,
              [wanted],
            );
            if (!source)
              throw new BadRequestException(
                `There is no source "${wanted}". Create it first.`,
              );
            sourceName = source.name;
            if (vendorInput) {
              const vendor = await this.ensureVendor(
                m,
                source.id,
                cleanStockName(vendorInput, VENDOR_NAME_MAX, 'vendor'),
              );
              vendorName = vendor.name;
            }
          }

          let affected: number;
          if (hasIds) {
            const [res] = await m.query<Array<{ n: number }>>(
              `WITH u AS (UPDATE pim_products SET stock_source = $1, stock_vendor = $2
                      WHERE id = ANY($3::bigint[]) RETURNING 1)
           SELECT count(*)::int AS n FROM u`,
              [sourceName, vendorName, dto.ids],
            );
            affected = res.n;
          } else {
            const { sql, params } = this.pim.filterClause(filters!);
            if (!sql)
              throw new BadRequestException(
                'Narrow the list with at least one filter before assigning a whole result set.',
              );
            const [counted] = await m.query<Array<{ n: number }>>(
              `SELECT count(*)::int AS n FROM pim_products p ${sql}`,
              params,
            );
            if (
              dto.expectedCount === undefined ||
              counted.n !== dto.expectedCount
            )
              throw new ConflictException(
                `The filters now match ${counted.n} products, not the ${dto.expectedCount ?? 'unconfirmed'} shown. Reload the list and try again.`,
              );
            const n = params.length;
            const [res] = await m.query<Array<{ n: number }>>(
              `WITH u AS (UPDATE pim_products SET stock_source = $${n + 1}, stock_vendor = $${n + 2}
                      WHERE id IN (SELECT p.id FROM pim_products p ${sql}) RETURNING 1)
           SELECT count(*)::int AS n FROM u`,
              [...params, sourceName, vendorName],
            );
            affected = res.n;
          }
          this.pim.clearCaches();
          this.logger.log(
            `PIM stock assignment: ${affected} products → ${sourceName ?? '(none)'}${vendorName ? ` / ${vendorName}` : ''}`,
          );
          return { updated: affected, source: sourceName, vendor: vendorName };
        }),
      'A vendor with that name was just added; try again.',
    );
  }
}
