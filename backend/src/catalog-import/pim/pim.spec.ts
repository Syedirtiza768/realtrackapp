import type { CatalogProduct } from '../entities/catalog-product.entity.js';
import { readPimImport } from './pim-import.js';
import { pimPublishBlock } from './pim-publish.js';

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
