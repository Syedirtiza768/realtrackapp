import { NotFoundException } from '@nestjs/common';
import { InventoryAccessService } from './inventory-access.service';
import type { User } from '../auth/entities/user.entity';

const ORG = '11111111-1111-1111-1111-111111111111';
const LEGACY = '22222222-2222-2222-2222-222222222222';
const STORE = '33333333-3333-3333-3333-333333333333';
const user = { id: 'u1' } as User;

function makeService(opts: {
  orgIds?: string[];
  legacy?: boolean;
  storeIds?: string[] | undefined;
  foundIds?: string[];
}) {
  const automotiveScope = {
    buildFilter: jest.fn(async (u: User | undefined, alias: string) =>
      u
        ? {
            sql: `(${alias}.vertical = :automotiveVertical OR ${alias}.vertical IS NULL) AND ${alias}.organizationId IN (:...automotiveOrganizationIds)`,
            params: {
              automotiveVertical: 'automotive',
              automotiveOrganizationIds: opts.orgIds ?? [ORG],
            },
            legacyOrganizationId: opts.legacy ? LEGACY : undefined,
          }
        : null,
    ),
  };
  const storeAccess = {
    resolveStoreFilter: jest.fn(async () => opts.storeIds),
  };
  const qb = {
    withDeleted: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getRawMany: jest.fn(async () =>
      (opts.foundIds ?? []).map((id) => ({ id })),
    ),
  };
  const repo = { createQueryBuilder: jest.fn(() => qb) };
  const service = new InventoryAccessService(
    repo as never,
    automotiveScope as never,
    storeAccess as never,
  );
  return { service, qb, automotiveScope, storeAccess };
}

describe('InventoryAccessService.rawScope', () => {
  it('applies no restriction without a user (internal calls)', async () => {
    const { service } = makeService({});
    await expect(service.rawScope(undefined, 'l', 1)).resolves.toEqual({
      clauses: [],
      params: [],
    });
  });

  it('limits to the user organizations and the automotive vertical, numbering from startIdx', async () => {
    const { service } = makeService({ storeIds: undefined });
    const scope = await service.rawScope(user, 'l', 4);
    expect(scope.params).toEqual(['automotive', [ORG]]);
    expect(scope.clauses).toEqual([
      '(l.vertical = $4 OR l.vertical IS NULL)',
      'l."organization_id" = ANY($5::uuid[])',
    ]);
  });

  it('lets legacy-organization members see untagged rows', async () => {
    const { service } = makeService({ legacy: true });
    const scope = await service.rawScope(user, 'l', 1);
    expect(scope.clauses[1]).toBe(
      '(l."organization_id" = ANY($2::uuid[]) OR l."organization_id" IS NULL)',
    );
  });

  it('limits store-scoped users to their stores plus rows in no store', async () => {
    const { service } = makeService({ storeIds: [STORE] });
    const scope = await service.rawScope(user, 'l', 1);
    expect(scope.params).toEqual(['automotive', [ORG], [STORE]]);
    expect(scope.clauses[2]).toContain('lci.store_id = ANY($3::uuid[])');
    expect(scope.clauses[2]).toContain(
      'l.id NOT IN (SELECT lci.listing_id FROM listing_channel_instances lci)',
    );
  });

  it('limits users with no stores to rows in no store', async () => {
    const { service } = makeService({ storeIds: [] });
    const scope = await service.rawScope(user, 'l', 1);
    expect(scope.params).toHaveLength(2);
    expect(scope.clauses[2]).toBe(
      'l.id NOT IN (SELECT lci.listing_id FROM listing_channel_instances lci)',
    );
  });
});

describe('InventoryAccessService.assertAccessible', () => {
  const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

  it('passes when every id is accessible', async () => {
    const { service, qb } = makeService({ foundIds: [A, B] });
    await expect(service.assertAccessible([A, B, A], user)).resolves.toBe(
      undefined,
    );
    expect(qb.where).toHaveBeenCalledWith('r.id IN (:...accessIds)', {
      accessIds: [A, B],
    });
    expect(qb.andWhere).toHaveBeenCalled();
  });

  it('answers 404 for a listing outside the user scope', async () => {
    const { service } = makeService({ foundIds: [] });
    await expect(service.assertAccessible(A, user)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('refuses a batch when any listing is outside the scope', async () => {
    const { service } = makeService({ foundIds: [A] });
    await expect(service.assertAccessible([A, B], user)).rejects.toThrow(
      '1 of the 2 selected listings were not found',
    );
  });

  it('does nothing for empty input or no user', async () => {
    const { service, qb } = makeService({});
    await service.assertAccessible([], user);
    await service.assertAccessible(undefined, user);
    await service.assertAccessible(A, undefined);
    expect(qb.getRawMany).not.toHaveBeenCalled();
  });
});
