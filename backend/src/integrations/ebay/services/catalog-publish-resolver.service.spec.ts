import { CatalogPublishResolverService } from './catalog-publish-resolver.service.js';
import type { CatalogProduct } from '../../../catalog-import/entities/catalog-product.entity.js';
import type { ListingRecord } from '../../../listings/listing-record.entity.js';

describe('CatalogPublishResolverService', () => {
  const listingId = '1ea01423-e593-41cf-96e7-a7d8eb0abbdd';
  const catalogId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  const listingRecord = {
    id: listingId,
    customLabelSku: 'BLA-17856',
    title: 'Test Part',
    itemPhotoUrl: 'https://cdn.example.com/a.jpg|https://cdn.example.com/b.jpg',
    startPriceNum: 99.99,
    quantityNum: 1,
    categoryId: '33696',
    description: 'desc',
    cBrand: 'Brand',
    cManufacturerPartNumber: 'MPN-1',
    cType: 'Mirror',
    conditionId: '3000',
    sourceFileName: 'import.csv',
    sourceRowNumber: 42,
  } as ListingRecord;

  function makeService(overrides?: {
    catalogProduct?: CatalogProduct | null;
    listingRecord?: ListingRecord | null;
    savedProduct?: CatalogProduct;
  }) {
    const catalogRepo = {
      findOne: jest.fn(async ({ where }: { where: Record<string, string> }) => {
        if (where.id === catalogId) return overrides?.catalogProduct ?? null;
        if (where.sku === listingRecord.customLabelSku) {
          return overrides?.catalogProduct ?? null;
        }
        return null;
      }),
      create: jest.fn((data: Partial<CatalogProduct>) => ({
        id: catalogId,
        ...data,
      })),
      save: jest.fn(async (p: CatalogProduct) => overrides?.savedProduct ?? p),
    };
    const listingRepo = {
      findOne: jest.fn(async ({ where }: { where: Record<string, string> }) => {
        if (where.id === listingId) {
          return overrides?.listingRecord ?? listingRecord;
        }
        if (where.customLabelSku === listingRecord.customLabelSku) {
          return overrides?.listingRecord ?? listingRecord;
        }
        return null;
      }),
    };
    const assetRepo = { find: jest.fn(async () => []) };

    const service = new CatalogPublishResolverService(
      catalogRepo as never,
      listingRepo as never,
      assetRepo as never,
      { getPreferredImageUrl: async (url: string) => url } as never,
    );
    return { service, catalogRepo, listingRepo };
  }

  it('creates catalog product from listing record id and returns images', async () => {
    const { service, catalogRepo } = makeService({ catalogProduct: null });
    const result = await service.resolve(listingId);
    expect(result).not.toBeNull();
    expect(catalogRepo.create).toHaveBeenCalled();
    expect(catalogRepo.save).toHaveBeenCalled();
    expect(result!.snapshot.catalogProductId).toBe(catalogId);
    expect(result!.snapshot.imageUrls.length).toBeGreaterThan(0);
    expect(result!.snapshot.listingRecordId).toBe(listingId);
  });

  it('backfills images when catalog product exists but image_urls empty', async () => {
    const emptyCatalog = {
      id: catalogId,
      sku: 'BLA-17856',
      title: 'Existing',
      imageUrls: [],
    } as unknown as CatalogProduct;
    const { service, catalogRepo } = makeService({
      catalogProduct: emptyCatalog,
    });
    const result = await service.resolve(listingId);
    expect(result!.snapshot.imageUrls).toHaveLength(2);
    expect(catalogRepo.save).toHaveBeenCalled();
  });

  it('keeps exact listing-record values when the catalog row differs', async () => {
    const staleCatalog = {
      id: catalogId,
      sku: 'STALE-CATALOG-SKU',
      title: 'Different catalog title',
      description: 'Different catalog description',
      price: 55,
      quantity: 9,
      imageUrls: ['https://cdn.example.com/catalog.jpg'],
    } as unknown as CatalogProduct;
    const { service } = makeService({ catalogProduct: staleCatalog });

    const result = await service.resolve(listingId);

    expect(result!.snapshot.title).toBe('Test Part');
    expect(result!.snapshot.description).toBe('desc');
    expect(result!.snapshot.sku).toBe('BLA-17856');
    expect(result!.snapshot.price).toBe(99.99);
    expect(result!.snapshot.quantity).toBe(1);
    expect(result!.snapshot.imageUrls[0]).toBe('https://cdn.example.com/a.jpg');
    expect(result!.warnings).toContain(
      'Catalog SKU differs from the reviewed listing custom label SKU; using the listing value for publish',
    );
  });

  it('selects one highest-resolution image for a FEBI publish snapshot', async () => {
    const febiListing = {
      ...listingRecord,
      cBrand: 'FEBI',
      itemPhotoUrl:
        'https://i.ebayimg.com/00/s/NTAyWDUzMA==/z/a/$_1.JPG|https://i.ebayimg.com/00/s/MTUwMFgxNTAw/z/b/$_1.JPG',
    } as ListingRecord;
    const { service } = makeService({
      catalogProduct: null,
      listingRecord: febiListing,
    });

    const result = await service.resolve(listingId);

    expect(result!.snapshot.imageUrls).toEqual([
      'https://i.ebayimg.com/00/s/MTUwMFgxNTAw/z/b/$_1.JPG',
    ]);
  });
});

describe('CatalogPublishResolverService.resolveForMarketplace (slice 4, D6)', () => {
  const usRow = {
    id: '11111111-1111-4111-8111-111111111111',
    customLabelSku: 'SKU-M',
    title: 'US title',
    marketplace: 'US',
    organizationId: 'org-1',
    itemPhotoUrl: 'https://cdn.example.com/a.jpg',
    startPriceNum: 100,
    quantityNum: 2,
  } as unknown as ListingRecord;
  const auRow = {
    ...usRow,
    id: '22222222-2222-4222-8222-222222222222',
    title: 'AU title',
    marketplace: 'AU',
    startPriceNum: 155,
  } as unknown as ListingRecord;
  const product = {
    id: '33333333-3333-4333-8333-333333333333',
    sku: 'SKU-M',
    price: 100,
    imageUrls: ['https://cdn.example.com/a.jpg'],
    organizationId: 'org-1',
  } as unknown as CatalogProduct;

  function makeService(
    opts: { sibling?: ListingRecord | null; vertical?: string } = {},
  ) {
    const rows = [usRow, auRow].map((r) => ({
      ...r,
      vertical: opts.vertical ?? null,
    }));
    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getOne: jest.fn(async () =>
        opts.sibling ? { id: opts.sibling.id } : null,
      ),
    };
    const catalogRepo = {
      findOne: jest.fn(async ({ where }: { where: Record<string, string> }) =>
        where.id === product.id || where.sku === product.sku
          ? { ...product, vertical: opts.vertical ?? null }
          : null,
      ),
      save: jest.fn(async (p: CatalogProduct) => p),
      create: jest.fn((p: Partial<CatalogProduct>) => p),
    };
    const listingRepo = {
      findOne: jest.fn(
        async ({ where }: { where: Record<string, string> }) =>
          rows.find((r) => r.id === where.id) ??
          (where.customLabelSku ? rows[0] : null),
      ),
      createQueryBuilder: jest.fn(() => qb),
    };
    const service = new CatalogPublishResolverService(
      catalogRepo as never,
      listingRepo as never,
      { find: jest.fn(async () => []) } as never,
      { getPreferredImageUrl: async (url: string) => url } as never,
    );
    return { service, qb };
  }

  it('publishes the SKU AU row to an AU store', async () => {
    const { service, qb } = makeService({ sibling: auRow });
    const result = await service.resolveForMarketplace(usRow.id, 'EBAY_AU');
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('= :mkt'),
      { mkt: 'AU' },
    );
    expect(result!.snapshot.listingRecordId).toBe(auRow.id);
    expect(result!.snapshot.title).toBe('AU title');
    expect(result!.snapshot.price).toBe(155);
    expect(result!.snapshot.priceMarketplace).toBe('AU');
    expect(result!.warnings).toContainEqual(
      expect.stringContaining('AU version'),
    );
  });

  it('keeps the selected row when the store is on its marketplace', async () => {
    const { service, qb } = makeService({ sibling: auRow });
    const result = await service.resolveForMarketplace(
      usRow.id,
      'EBAY_MOTORS_US',
    );
    expect(qb.getOne).not.toHaveBeenCalled();
    expect(result!.snapshot.listingRecordId).toBe(usRow.id);
    expect(result!.snapshot.priceMarketplace).toBe('US');
  });

  it('keeps the selected row (price in its own currency) when the SKU has no row for the store', async () => {
    const { service } = makeService({ sibling: null });
    const result = await service.resolveForMarketplace(auRow.id, 'EBAY_US');
    expect(result!.snapshot.listingRecordId).toBe(auRow.id);
    expect(result!.snapshot.priceMarketplace).toBe('AU');
  });

  it('starts from the US master when given a catalog product id for a US store', async () => {
    const { service, qb } = makeService({ sibling: auRow });
    const result = await service.resolveForMarketplace(product.id, 'EBAY_US');
    expect(qb.getOne).not.toHaveBeenCalled();
    expect(result!.snapshot.priceMarketplace).toBe('US');
  });

  it('leaves non-automotive rows alone', async () => {
    const { service, qb } = makeService({
      sibling: auRow,
      vertical: 'fashion',
    });
    const result = await service.resolveForMarketplace(usRow.id, 'EBAY_AU');
    expect(qb.getOne).not.toHaveBeenCalled();
    expect(result!.snapshot.listingRecordId).toBe(usRow.id);
  });
});
