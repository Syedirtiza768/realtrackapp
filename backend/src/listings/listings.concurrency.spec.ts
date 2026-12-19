import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ListingsService } from './listings.service.js';
import { ListingRecord } from './listing-record.entity.js';
import { ListingRevision } from './listing-revision.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { ListingActionLog } from '../integrations/ebay/entities/listing-action-log.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { TeamsService } from '../teams/teams.service.js';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';

const mockUser = {
  id: 'user-1',
  email: 'test@test.com',
  name: 'Test',
  role: 'user',
  active: true,
  lastLoginAt: null,
  createdAt: new Date(),
};

describe('ListingsService concurrency', () => {
  let service: ListingsService;
  let findOne: jest.Mock;
  let save: jest.Mock;

  beforeEach(async () => {
    findOne = jest.fn();
    save = jest.fn().mockImplementation((_entity, data) =>
      Promise.resolve({
        ...data,
        version: typeof data.version === 'number' ? data.version + 1 : 4,
      }),
    );

    const module = await Test.createTestingModule({
      providers: [
        ListingsService,
        {
          provide: getRepositoryToken(ListingRecord),
          useValue: {
            findOne: jest.fn(),
            createQueryBuilder: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(ListingRevision),
          useValue: {},
        },
        {
          provide: getRepositoryToken(CatalogProduct),
          useValue: { findOneBy: jest.fn() },
        },
        {
          provide: getRepositoryToken(ListingActionLog),
          useValue: { create: jest.fn(), save: jest.fn() },
        },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn(async (fn) =>
              fn({
                findOne,
                save,
                update: jest.fn().mockResolvedValue({ affected: 1 }),
                create: jest.fn((_entity, data) => data),
                createQueryBuilder: jest.fn(() => ({
                  where: jest.fn().mockReturnThis(),
                  andWhere: jest.fn().mockReturnThis(),
                  withDeleted: jest.fn().mockReturnThis(),
                  getOne: findOne,
                })),
              }),
            ),
          },
        },
        {
          provide: RbacService,
          useValue: {
            getPermissionKeysForUser: jest
              .fn()
              .mockResolvedValue(
                new Set([
                  'listings.update',
                  'listings.revise',
                  'listings.price_override',
                  'listings.approve',
                ]),
              ),
            userHasPermission: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: StoreAccessService,
          useValue: {
            resolveStoreFilter: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: TeamsService,
          useValue: { getUserTeamIds: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: AutomotiveAccessScopeService,
          useValue: {
            buildFilter: jest.fn().mockResolvedValue(null),
            resolveWriteOrganizationId: jest.fn().mockResolvedValue('org-1'),
          },
        },
      ],
    }).compile();

    service = module.get(ListingsService);
  });

  it('patchStatus succeeds when version matches', async () => {
    findOne.mockResolvedValue({
      id: 'listing-1',
      status: 'draft',
      version: 3,
      publishedAt: null,
      organizationId: null,
    });

    const result = await service.patchStatus(
      'listing-1',
      {
        status: 'ready',
        version: 3,
      },
      mockUser as any,
    );

    expect(result.listing.status).toBe('ready');
    expect(save).toHaveBeenCalled();
  });

  it('patchStatus throws 409 when version is stale', async () => {
    findOne.mockResolvedValue({
      id: 'listing-1',
      status: 'draft',
      version: 5,
      publishedAt: null,
      organizationId: null,
    });

    await expect(
      service.patchStatus(
        'listing-1',
        { status: 'ready', version: 3 },
        mockUser as any,
      ),
    ).rejects.toMatchObject({
      response: {
        currentVersion: 5,
        yourVersion: 3,
      },
    });
    await expect(
      service.patchStatus(
        'listing-1',
        { status: 'ready', version: 3 },
        mockUser as any,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('patchStatus throws 404 when listing missing', async () => {
    findOne.mockResolvedValue(null);
    await expect(
      service.patchStatus(
        'missing',
        { status: 'ready', version: 1 },
        mockUser as any,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('update syncs startPriceNum and propagates price to catalog + siblings, converted per currency', async () => {
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    // Sibling versions of the SKU (the edited row is excluded by the query).
    const find = jest.fn().mockResolvedValue([
      { id: 'sib-au', marketplace: 'AU' },
      { id: 'sib-de', marketplace: 'DE' },
      { id: 'sib-uk', marketplace: 'UK' },
    ]);
    const dataSource = {
      transaction: jest.fn(async (fn: (em: unknown) => Promise<unknown>) =>
        fn({
          findOne,
          find,
          save,
          update,
          create: jest.fn((_entity: unknown, data: unknown) => data),
          createQueryBuilder: jest.fn(() => ({
            where: jest.fn().mockReturnThis(),
            andWhere: jest.fn().mockReturnThis(),
            withDeleted: jest.fn().mockReturnThis(),
            getOne: findOne,
          })),
        }),
      ),
    };
    (service as unknown as { dataSource: typeof dataSource }).dataSource =
      dataSource as never;

    findOne
      .mockResolvedValueOnce({
        id: 'listing-base',
        status: 'draft',
        version: 3,
        customLabelSku: 'BLA-18699',
        startPrice: '100.00',
        startPriceNum: 100,
        quantity: '1',
        quantityNum: 1,
        organizationId: null,
      })
      .mockResolvedValueOnce(null); // no existing revision

    save.mockImplementation((_entity, data) =>
      Promise.resolve({
        ...data,
        version: 4,
      }),
    );

    const result = await service.update(
      'listing-base',
      { version: 3, startPrice: '59' },
      mockUser as any,
    );

    expect(result.listing.startPrice).toBe('59');
    expect(result.listing.startPriceNum).toBe(59);
    // The edited row has no marketplace = US: base price 59 USD.
    expect(update).toHaveBeenCalledWith(
      CatalogProduct,
      expect.objectContaining({ sku: 'BLA-18699' }),
      { price: 59 },
    );
    expect(update).toHaveBeenCalledWith(
      ListingRecord,
      { id: 'sib-au' },
      { startPrice: '91.45', startPriceNum: 91.45 },
    );
    expect(update).toHaveBeenCalledWith(
      ListingRecord,
      { id: 'sib-de' },
      { startPrice: '54.28', startPriceNum: 54.28 },
    );
    // No known rate for UK: its price is left alone.
    expect(update).not.toHaveBeenCalledWith(
      ListingRecord,
      { id: 'sib-uk' },
      expect.anything(),
    );
  });

  it('an AU price edit sets the US base and the other versions from it', async () => {
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    const find = jest.fn().mockResolvedValue([
      { id: 'sib-us', marketplace: 'US' },
      { id: 'sib-de', marketplace: 'DE' },
    ]);
    (service as unknown as { dataSource: unknown }).dataSource = {
      transaction: jest.fn(async (fn: (em: unknown) => Promise<unknown>) =>
        fn({
          findOne,
          find,
          save,
          update,
          create: jest.fn((_entity: unknown, data: unknown) => data),
          createQueryBuilder: jest.fn(() => ({
            where: jest.fn().mockReturnThis(),
            andWhere: jest.fn().mockReturnThis(),
            withDeleted: jest.fn().mockReturnThis(),
            getOne: findOne,
          })),
        }),
      ),
    };
    findOne
      .mockResolvedValueOnce({
        id: 'listing-au',
        status: 'draft',
        version: 2,
        customLabelSku: 'BLA-1',
        marketplace: 'AU',
        startPrice: '100.00',
        startPriceNum: 100,
        organizationId: null,
      })
      .mockResolvedValueOnce(null);
    save.mockImplementation((_entity, data) => Promise.resolve({ ...data, version: 3 }));

    await service.update('listing-au', { version: 2, startPrice: '155.00' }, mockUser as any);

    expect(update).toHaveBeenCalledWith(CatalogProduct, expect.objectContaining({ sku: 'BLA-1' }), { price: 100 });
    expect(update).toHaveBeenCalledWith(ListingRecord, { id: 'sib-us' }, { startPrice: '100.00', startPriceNum: 100 });
    expect(update).toHaveBeenCalledWith(ListingRecord, { id: 'sib-de' }, { startPrice: '92.00', startPriceNum: 92 });
  });
  describe('bulkUpdate price changes (2026-12-19)', () => {
    function wireBulk(rows: Record<string, unknown>[]) {
      const update = jest.fn().mockResolvedValue({ affected: 1 });
      const getOne = jest.fn();
      rows.forEach((row) => getOne.mockResolvedValueOnce(row));
      const em = {
        save: jest.fn((_e: unknown, data: Record<string, unknown>) => Promise.resolve({ ...data })),
        // Each SKU has one other version, on the US marketplace.
        find: jest.fn(async () => [{ id: 'sibling', marketplace: 'US' }]),
        update,
        createQueryBuilder: jest.fn(() => ({
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          withDeleted: jest.fn().mockReturnThis(),
          getOne,
        })),
      };
      (service as unknown as { dataSource: unknown }).dataSource = {
        transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) => fn(em)),
      };
      return { em, update };
    }

    it('marks up each listing from its own price and propagates it like a single edit', async () => {
      const { em, update } = wireBulk([
        { id: 'a', customLabelSku: 'SKU-A', startPrice: '100.00', startPriceNum: 100, organizationId: null, vertical: null, version: 1 },
        { id: 'b', customLabelSku: 'SKU-B', startPrice: '19.99', startPriceNum: 19.99, organizationId: null, vertical: null, version: 1 },
      ]);
      const res = await service.bulkUpdate(
        { ids: ['a', 'b'], changes: {}, priceAdjust: { mode: 'markup', percentage: 10 } } as never,
        mockUser as never,
      );
      expect(res).toEqual({ updated: 2, failed: [] });
      const saved = em.save.mock.calls.map((c) => c[1] as Record<string, unknown>);
      expect(saved.map((r) => [r.startPrice, r.startPriceNum])).toEqual([
        ['110.00', 110],
        ['21.99', 21.99],
      ]);
      expect(update).toHaveBeenCalledWith(CatalogProduct, expect.objectContaining({ sku: 'SKU-A' }), { price: 110 });
      expect(update).toHaveBeenCalledWith(CatalogProduct, expect.objectContaining({ sku: 'SKU-B' }), { price: 21.99 });
      expect(update).toHaveBeenCalledWith(
        ListingRecord,
        { id: 'sibling' },
        { startPrice: '21.99', startPriceNum: 21.99 },
      );
    });

    it('reports a listing without a price as not changed', async () => {
      const { em } = wireBulk([{ id: 'a', customLabelSku: 'SKU-A', startPrice: null, startPriceNum: null, version: 1 }]);
      const res = await service.bulkUpdate(
        { ids: ['a'], changes: {}, priceAdjust: { mode: 'markdown', percentage: 5 } } as never,
        mockUser as never,
      );
      expect(res.updated).toBe(0);
      expect(res.failed[0].error).toMatch(/no price/);
      expect(em.save).not.toHaveBeenCalled();
    });

    it('a status-only change does not touch catalogue prices', async () => {
      const { update } = wireBulk([{ id: 'a', customLabelSku: 'SKU-A', startPrice: '5', startPriceNum: 5, version: 1 }]);
      const res = await service.bulkUpdate({ ids: ['a'], changes: { status: 'archived' } } as never, mockUser as never);
      expect(res.updated).toBe(1);
      expect(update).not.toHaveBeenCalled();
    });
  });
});
