import { Injectable, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity.js';
import { Store } from './entities/store.entity.js';
import {
  UserStoreAssignment,
  type StoreAccessLevel,
} from './entities/user-store-assignment.entity.js';

const LEVEL_RANK: Record<StoreAccessLevel, number> = {
  view: 0,
  operate: 1,
  admin: 2,
};

/**
 * A person's access level per store: their own assignments plus `operate` on
 * the stores of every active team they belong to (team_stores), whichever is
 * higher. Does not look at users.store_access_all.
 */
export async function effectiveStoreLevels(
  db: { query: (sql: string, params: unknown[]) => Promise<unknown> },
  userId: string,
): Promise<Map<string, StoreAccessLevel>> {
  const rows = (await db.query(
    `SELECT store_id, access_level FROM user_store_assignments WHERE user_id = $1
     UNION ALL
     SELECT ts.store_id, 'operate' FROM team_stores ts
       JOIN teams t ON t.id = ts.team_id AND t.active
       JOIN team_members tm ON tm.team_id = t.id
      WHERE tm.user_id = $1`,
    [userId],
  )) as Array<{ store_id: string; access_level: StoreAccessLevel }>;
  const levels = new Map<string, StoreAccessLevel>();
  for (const row of rows) {
    const current = levels.get(row.store_id);
    if (!current || LEVEL_RANK[row.access_level] > LEVEL_RANK[current])
      levels.set(row.store_id, row.access_level);
  }
  return levels;
}

@Injectable()
export class StoreAccessService {
  constructor(
    @InjectRepository(UserStoreAssignment)
    private readonly assignmentRepo: Repository<UserStoreAssignment>,
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
  ) {}

  /**
   * Get the set of store IDs a user has access to.
   * If storeAccessAll is true, returns all stores (no filter).
   */
  async getAccessibleStoreIds(user: User): Promise<Set<string>> {
    if (user.storeAccessAll) {
      const all = await this.storeRepo.find({ select: ['id'] });
      return new Set(all.map((s) => s.id));
    }

    return new Set((await this.levels(user.id)).keys());
  }

  private levels(userId: string) {
    return effectiveStoreLevels(this.assignmentRepo.manager, userId);
  }

  /**
   * Get store IDs the user can access at the given minimum level.
   */
  async getStoreIdsAtLevel(
    user: User,
    minLevel: StoreAccessLevel,
  ): Promise<Set<string>> {
    if (user.storeAccessAll) {
      const all = await this.storeRepo.find({ select: ['id'] });
      return new Set(all.map((s) => s.id));
    }

    const levels = await this.levels(user.id);
    return new Set(
      [...levels]
        .filter(([, level]) => LEVEL_RANK[level] >= LEVEL_RANK[minLevel])
        .map(([storeId]) => storeId),
    );
  }

  /**
   * Check if a user has access to a specific store at the given minimum level.
   * Throws ForbiddenException if not.
   */
  async assertStoreAccess(
    user: User,
    storeId: string,
    minLevel: StoreAccessLevel = 'view',
  ): Promise<void> {
    if (user.storeAccessAll) return;

    const level = (await this.levels(user.id)).get(storeId);
    if (!level) {
      throw new ForbiddenException(
        `You do not have access to store ${storeId}`,
      );
    }
    if (LEVEL_RANK[level] < LEVEL_RANK[minLevel]) {
      throw new ForbiddenException(
        `Insufficient access level for store ${storeId}. Required: ${minLevel}, have: ${level}`,
      );
    }
  }

  /**
   * Publishing: a user limited to assigned stores may use only stores they
   * have at `operate` or higher.
   */
  async assertStores(
    user: User,
    storeIds: string[],
    minLevel: StoreAccessLevel = 'operate',
  ): Promise<void> {
    if (user.storeAccessAll) return;
    for (const id of new Set(storeIds))
      await this.assertStoreAccess(user, id, minLevel);
  }

  /** The same for targets given by eBay account (its primary store). */
  async assertAccounts(
    user: User,
    organizationId: string,
    ebayAccountIds: string[],
  ): Promise<void> {
    if (user.storeAccessAll || !ebayAccountIds.length) return;
    const ids = [...new Set(ebayAccountIds)];
    const rows = await this.assignmentRepo.manager.query<
      Array<{ id: string; primary_store_id: string | null }>
    >(
      `SELECT id, primary_store_id FROM connected_ebay_accounts
        WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
      [organizationId, ids],
    );
    const byId = new Map(rows.map((r) => [r.id, r.primary_store_id]));
    for (const id of ids) {
      const storeId = byId.get(id);
      if (!storeId)
        throw new ForbiddenException(
          `You do not have access to eBay account ${id}`,
        );
      await this.assertStoreAccess(user, storeId, 'operate');
    }
  }

  /**
   * Get all assignments for a user (admin use).
   */
  async getUserAssignments(userId: string): Promise<UserStoreAssignment[]> {
    return this.assignmentRepo.find({
      where: { userId },
      relations: ['store'],
    });
  }

  /**
   * Assign or update a user's access to a store.
   */
  async setAssignment(
    userId: string,
    storeId: string,
    accessLevel: StoreAccessLevel,
  ): Promise<UserStoreAssignment> {
    const existing = await this.assignmentRepo.findOne({
      where: { userId, storeId },
    });
    if (existing) {
      existing.accessLevel = accessLevel;
      return this.assignmentRepo.save(existing);
    }
    return this.assignmentRepo.save(
      this.assignmentRepo.create({ userId, storeId, accessLevel }),
    );
  }

  /**
   * Remove a user's assignment to a store.
   */
  async removeAssignment(userId: string, storeId: string): Promise<void> {
    await this.assignmentRepo.delete({ userId, storeId });
  }

  /**
   * Build a WHERE clause fragment for store-filtered listing queries.
   * Returns an array of store IDs to filter by, or undefined (meaning "all").
   * An empty array means the user has scoped access but no store assignments —
   * they may still view catalog listings not tied to any store.
   */
  async resolveStoreFilter(
    user: User | undefined,
  ): Promise<string[] | undefined> {
    if (!user || user.storeAccessAll) return undefined;
    const storeIds = await this.getAccessibleStoreIds(user);
    if (storeIds.size === 0) return [];
    return [...storeIds];
  }

  /** Listings with no channel instance (catalog imports, etc.). */
  static readonly UNSCOPED_LISTINGS_SQL = `r.id NOT IN (SELECT lci.listing_id FROM listing_channel_instances lci)`;

  /** Listings in the user's stores plus unscoped catalog listings. */
  static readonly SCOPED_LISTINGS_SQL = `(r.id IN (SELECT lci.listing_id FROM listing_channel_instances lci WHERE lci.store_id IN (:...storeIds))
      OR r.id NOT IN (SELECT lci.listing_id FROM listing_channel_instances lci))`;

  /**
   * Set the storeAccessAll flag for a user.
   */
  async setAccessAll(userId: string, value: boolean): Promise<void> {
    await this.storeRepo.manager
      .createQueryBuilder()
      .update(User)
      .set({ storeAccessAll: value } as any)
      .where('id = :id', { id: userId })
      .execute();
  }
}
