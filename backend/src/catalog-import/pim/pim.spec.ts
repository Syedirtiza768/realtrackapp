import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../../auth/automotive-access-scope.service.js';
import type { User } from '../../auth/entities/user.entity.js';
import type { UserOrganizationService } from '../../auth/user-organization.service.js';
import type { StoreAccessService } from '../../channels/store-access.service.js';
import type { VinDecodeService } from '../../fitment/vin-decode.service.js';
import type { StockAccessService } from '../../stock/stock-access.service.js';
import type { CatalogProduct } from '../entities/catalog-product.entity.js';
import { readPimImport } from './pim-import.js';
import { pimPublishBlock } from './pim-publish.js';
import { PimService } from './pim.service.js';

describe('PIM workspace discovery', () => {
  it.each([
    [
      ['legacy', 'current', 'empty'],
      ['legacy', 'current'],
    ],
    [['current', 'empty'], ['current']],
  ])(
    'maps legacy rows only for members and omits empty workspaces (%j)',
    async (memberships, expected) => {
      const organizations = {
        listForUser: jest
          .fn()
          .mockResolvedValue(
            memberships.map((organizationId) => ({ organizationId })),
          ),
      } as unknown as UserOrganizationService;
      const scope = new AutomotiveAccessScopeService(
        organizations,
        new ConfigService({ LEGACY_AUTOMOTIVE_ORGANIZATION_ID: 'legacy' }),
      );
      const getRawMany = jest
        .fn()
        .mockResolvedValue([
          { organizationId: null },
          { organizationId: 'current' },
          ...(memberships.includes('legacy')
            ? [{ organizationId: 'legacy' }]
            : []),
        ]);
      const query = {
        select: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getRawMany,
      };
      const db = {
        getRepository: () => ({ createQueryBuilder: () => query }),
      } as unknown as DataSource;
      const service = new PimService(
        db,
        scope,
        {} as StockAccessService,
        {} as VinDecodeService,
        {} as StoreAccessService,
      );

      await expect(
        service.workspaces({ id: 'inspector' } as User),
      ).resolves.toEqual({ organizationIds: expected });
      expect(query.where).toHaveBeenCalledWith(
        expect.stringContaining('p.vertical = :automotiveVertical'),
        {
          automotiveVertical: 'automotive',
          automotiveOrganizationIds: memberships,
        },
      );
      expect(query.where).toHaveBeenCalledWith(
        memberships.includes('legacy')
          ? expect.stringContaining('p.organizationId IS NULL')
          : expect.not.stringContaining('p.organizationId IS NULL'),
        expect.any(Object),
      );
    },
  );
});

describe('PIM intake fields', () => {
  it('keeps production and stock intake dates separate', () => {
    expect(
      readPimImport({
        sku: 'BLA-123',
        pimStockSource: 'BLACKLINE',
        pimProductionType: 'Studio Listing',
        pimProducedOn: '2026-12-01',
        pimStockedOn: '2026-12-02',
        pimBinReference: 'A1-13',
      }),
    ).toEqual({
      fields: {
        pimStockSource: 'blackline',
        pimProductionType: 'studio',
        pimProducedOn: '2026-12-01',
        pimStockedOn: '2026-12-02',
        pimBinReference: 'A1-13',
      },
    });
  });

  it('rejects invalid dates, used-vendor intake and unidentified physical rows', () => {
    expect(
      readPimImport({
        sku: 'BLA-123',
        pimStockSource: 'blackline',
        pimProducedOn: '2026-02-30',
      }).error,
    ).toMatch(/dates/);
    expect(
      readPimImport({ sku: 'LEGACY-123', pimStockSource: 'used_vendor' }).error,
    ).toMatch(/active stock-source/);
    expect(readPimImport({ pimStockSource: 'new_vendor' }).error).toMatch(
      /stable SKU/,
    );
    expect(
      readPimImport({
        sku: '123',
        pimStockSource: 'owned_new',
        pimProductionType: 'studio',
      }).error,
    ).toMatch(/Blackline/);
    expect(readPimImport({ title: 'Untyped legacy row' })).toEqual({
      fields: {},
    });
  });

  it('applies an explicit vendor discount to the incoming sheet price once', () => {
    expect(
      readPimImport({
        sku: 'FEB-123',
        pimStockSource: 'new_vendor',
        price: '100.50',
        pimVendorDiscount: '20',
      }).fields?.price,
    ).toBe(80.4);
    expect(
      readPimImport({
        sku: 'FEB-123',
        pimStockSource: 'new_vendor',
        price: '100.50',
        pimVendorDiscount: '120',
      }).error,
    ).toMatch(/percentage/);
  });
});

describe('PIM eBay release gates', () => {
  function product(fields: Partial<CatalogProduct>): CatalogProduct {
    return fields as CatalogProduct;
  }

  it('keeps existing products and other verticals compatible', () => {
    expect(pimPublishBlock(product({}))).toBeUndefined();
    expect(
      pimPublishBlock(
        product({ vertical: 'fashion', pimProductionType: 'catalog' }),
      ),
    ).toBeUndefined();
  });

  it('holds offline, unresolved water damage and unapproved Catalog inventory', () => {
    expect(pimPublishBlock(product({ pimStockSource: 'donor_600' }))).toMatch(
      /offline/,
    );
    expect(pimPublishBlock(product({ pimEngineCondition: 'ENG WD' }))).toMatch(
      /Water-damaged/,
    );
    expect(
      pimPublishBlock(
        product({ pimProductionType: 'catalog', pimReviewState: 'submitted' }),
      ),
    ).toMatch(/approval/);
    expect(
      pimPublishBlock(
        product({
          pimProductionType: 'catalog',
          pimReviewState: 'approved',
          quantity: 0,
        }),
      ),
    ).toMatch(/quantity/);
    expect(
      pimPublishBlock(
        product({
          pimProductionType: 'catalog',
          pimReviewState: 'approved',
          quantity: 1,
        }),
      ),
    ).toBeUndefined();
  });

  it('checks the catalog and outgoing eBay condition for a parts-only engine', () => {
    const engine = product({
      pimPartClass: 'engine',
      pimEngineCondition: 'ENG PO',
      pimReviewState: 'approved',
      conditionId: '7000',
    });
    expect(pimPublishBlock(engine, 'USED_GOOD')).toMatch(/7000/);
    expect(pimPublishBlock(engine, 'FOR_PARTS_OR_NOT_WORKING')).toBeUndefined();
  });
});
