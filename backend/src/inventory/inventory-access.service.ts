import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { ListingRecord } from '../listings/listing-record.entity.js';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import type { User } from '../auth/entities/user.entity.js';

/** Raw-SQL access clauses with positional parameters ($n). */
export type RawAccessScope = { clauses: string[]; params: unknown[] };

/**
 * Organization, vertical and store boundary for the Inventory (Workbench)
 * endpoints.
 *
 * It applies exactly the rules the Catalog endpoints apply
 * (`ListingsService.buildStoreFilter`, `SearchService.buildStoreFilterSql`):
 * automotive or untagged rows of the user's organizations (untagged legacy
 * rows only for members of the legacy automotive organization), and, for users
 * without all-store access, rows in their stores plus rows in no store.
 *
 * Until 2026-12-19 the Workbench list, facets, detail, delete and per-listing
 * actions applied team scope only, so other organizations' rows were visible
 * and deletable there.
 */
@Injectable()
export class InventoryAccessService {
  constructor(
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    private readonly automotiveScope: AutomotiveAccessScopeService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  /**
   * Access clauses for raw SQL on `listing_records <alias>`. Parameters are
   * numbered from `startIdx`; the caller appends `params` to its own list.
   * No user (internal call) means no restriction, as in the Catalog service.
   */
  async rawScope(
    user: User | undefined,
    alias: string,
    startIdx: number,
  ): Promise<RawAccessScope> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (!user) return { clauses, params };
    let idx = startIdx;

    const org = await this.automotiveScope.buildFilter(user, alias);
    if (org) {
      const verticalIdx = idx++;
      params.push(org.params.automotiveVertical);
      clauses.push(
        `(${alias}.vertical = $${verticalIdx} OR ${alias}.vertical IS NULL)`,
      );
      const orgIdx = idx++;
      params.push(org.params.automotiveOrganizationIds);
      clauses.push(
        org.legacyOrganizationId
          ? `(${alias}."organization_id" = ANY($${orgIdx}::uuid[]) OR ${alias}."organization_id" IS NULL)`
          : `${alias}."organization_id" = ANY($${orgIdx}::uuid[])`,
      );
    }

    const storeIds = await this.storeAccess.resolveStoreFilter(user);
    if (storeIds !== undefined) {
      const unscoped = `${alias}.id NOT IN (SELECT lci.listing_id FROM listing_channel_instances lci)`;
      if (storeIds.length === 0) {
        clauses.push(unscoped);
      } else {
        const storeIdx = idx++;
        params.push(storeIds);
        clauses.push(
          `(${alias}.id IN (SELECT lci.listing_id FROM listing_channel_instances lci WHERE lci.store_id = ANY($${storeIdx}::uuid[])) OR ${unscoped})`,
        );
      }
    }
    return { clauses, params };
  }

  /** The same boundary for a TypeORM query builder over `listing_records`. */
  async applyToQueryBuilder<T extends object>(
    qb: SelectQueryBuilder<T>,
    user: User | undefined,
    alias: string,
  ): Promise<SelectQueryBuilder<T>> {
    if (!user) return qb;
    const org = await this.automotiveScope.buildFilter(user, alias);
    if (org) qb.andWhere(org.sql, org.params);
    const storeIds = await this.storeAccess.resolveStoreFilter(user);
    if (storeIds !== undefined) {
      const sqlFor = (sql: string) => sql.replace(/\br\.id\b/g, `${alias}.id`);
      if (storeIds.length === 0) {
        qb.andWhere(sqlFor(StoreAccessService.UNSCOPED_LISTINGS_SQL));
      } else {
        qb.andWhere(sqlFor(StoreAccessService.SCOPED_LISTINGS_SQL), {
          storeIds,
        });
      }
    }
    return qb;
  }

  /**
   * Throws 404 unless every listing id is one the user may access, so other
   * organizations' rows look the same as missing ones. Soft-deleted rows count
   * as existing; the action itself decides what to do with them.
   */
  async assertAccessible(
    ids: string | string[] | undefined | null,
    user: User | undefined,
  ): Promise<void> {
    const list = [
      ...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean)),
    ] as string[];
    if (!user || list.length === 0) return;
    const qb = this.listingRepo
      .createQueryBuilder('r')
      .withDeleted()
      .select('r.id', 'id')
      .where('r.id IN (:...accessIds)', { accessIds: list });
    await this.applyToQueryBuilder(qb, user, 'r');
    const rows: Array<{ id: string }> = await qb.getRawMany();
    const found = new Set(rows.map((row) => row.id));
    const missing = list.filter((id) => !found.has(id));
    if (missing.length === 0) return;
    if (list.length === 1) {
      throw new NotFoundException(`Listing ${list[0]} not found`);
    }
    throw new NotFoundException(
      `${missing.length} of the ${list.length} selected listings were not found`,
    );
  }
}
