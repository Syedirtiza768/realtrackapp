import { hostExportProductPhotos } from './export-photo-hosting.util.js';

class Product {
  constructor(
    public sku: string,
    public imageUrls: string[] | null,
    public title = 'Part',
  ) {}

  get label(): string {
    return `${this.sku}:${this.title}`;
  }
}

const S3 = 'https://bucket.s3.amazonaws.com/mhn/image-drive/1/';

describe('hostExportProductPhotos', () => {
  it('replaces each photo with its eBay-hosted URL and keeps order', async () => {
    const host = jest.fn(async (urls: string[]) =>
      urls.map((u) => u.replace(S3, 'https://i.ebayimg.com/x/')),
    );
    const result = await hostExportProductPhotos(
      [new Product('A-1', [`${S3}a.jpg`, `${S3}b.jpg`])],
      host,
    );
    expect(result.products.map((p) => p.imageUrls)).toEqual([
      ['https://i.ebayimg.com/x/a.jpg', 'https://i.ebayimg.com/x/b.jpg'],
    ]);
    expect(result.excludedSkus).toEqual([]);
    expect(result.failedPhotoCount).toBe(0);
  });

  it('keeps the entity prototype so getters still work on the copy', async () => {
    const result = await hostExportProductPhotos(
      [new Product('A-1', [`${S3}a.jpg`], 'Hinge')],
      async () => ['https://i.ebayimg.com/x/a.jpg'],
    );
    const [copy] = result.products as Product[];
    expect(copy).toBeInstanceOf(Product);
    expect(copy.label).toBe('A-1:Hinge');
  });

  it('does not change the input products', async () => {
    const input = new Product('A-1', [`${S3}a.jpg`]);
    await hostExportProductPhotos([input], async () => ['https://i.ebayimg.com/x/a.jpg']);
    expect(input.imageUrls).toEqual([`${S3}a.jpg`]);
  });

  it('excludes a product whose photos all fail, and counts the failed photos', async () => {
    const host = jest.fn(async (urls: string[]) =>
      urls[0].endsWith('good.jpg') ? ['https://i.ebayimg.com/x/good.jpg'] : [],
    );
    const result = await hostExportProductPhotos(
      [
        new Product('OK-1', [`${S3}good.jpg`, `${S3}missing.jpg`]),
        new Product('BAD-1', [`${S3}missing.jpg`]),
      ],
      host,
    );
    expect(result.products.map((p) => p.sku)).toEqual(['OK-1']);
    expect(result.excludedSkus).toEqual(['BAD-1']);
    expect(result.failedPhotoCount).toBe(1 + 1);
  });

  it('excludes a product when hosting throws, without failing the others', async () => {
    const host = jest.fn(async (urls: string[]) => {
      if (urls[0].includes('boom')) throw new Error('no eBay token');
      return ['https://i.ebayimg.com/x/ok.jpg'];
    });
    const result = await hostExportProductPhotos(
      [new Product('BOOM-1', [`${S3}boom.jpg`]), new Product('OK-1', [`${S3}ok.jpg`])],
      host,
    );
    expect(result.products.map((p) => p.sku)).toEqual(['OK-1']);
    expect(result.excludedSkus).toEqual(['BOOM-1']);
  });

  it('excludes products with no photo URLs without calling the host', async () => {
    const host = jest.fn(async () => ['https://i.ebayimg.com/x/a.jpg']);
    const result = await hostExportProductPhotos(
      [new Product('NONE-1', null), new Product('BLANK-1', ['  '])],
      host,
    );
    expect(host).not.toHaveBeenCalled();
    expect(result.excludedSkus).toEqual(['NONE-1', 'BLANK-1']);
    expect(result.products).toEqual([]);
  });
});
