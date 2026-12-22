import * as XLSX from 'xlsx';
import { TemplateGeneratorService } from './template-generator.service.js';
import type { CatalogProduct } from './entities/catalog-product.entity.js';

function product(location: string | null): CatalogProduct {
  return {
    sku: 'BU1-1',
    categoryId: '33705',
    categoryName: 'Trim',
    title: '2013 BMW X5 Trim Panel 51166969545 OEM Used',
    price: 93.99,
    quantity: 1,
    location,
    imageUrls: ['https://i.ebayimg.com/x/1.JPG'],
  } as unknown as CatalogProduct;
}

function read(format: 'us' | 'au' | 'de', location: string | null) {
  const buf = new TemplateGeneratorService().generateSingleTemplate([product(location)], format, () => undefined);
  const rows = XLSX.read(buf, { type: 'buffer' }).Sheets[
    XLSX.read(buf, { type: 'buffer' }).SheetNames[0]
  ];
  const data = XLSX.utils.sheet_to_json<string[]>(rows, { header: 1, defval: '' });
  const hi = data.findIndex((r) => String(r[0]).startsWith("*Action"));
  const header = data[hi].map((h) => String(h).trim());
  const row = data[hi + 1];
  const col = (name: string) => String(row[header.indexOf(name)] ?? '');
  return { action: header[0], location: col('Location') };
}

function readUs(location: string | null) {
  return read('us', location);
}

describe('template item location', () => {
  it.each(['au', 'de'] as const)('%s template lists items in Dubai, AE', (format) => {
    const got = read(format, 'Dubai, AE');
    expect(got.action).toMatch(/Country=AE\|/);
    expect(got.location).toBe('Dubai');
  });

  it('sets the Action header country to AE, not US', () => {
    expect(readUs('Dubai, AE').action).toBe(
      '*Action(SiteID=eBayMotors|Country=AE|Currency=USD|Version=1193)',
    );
  });

  it('writes the city only in the Location column', () => {
    expect(readUs('Dubai, AE').location).toBe('Dubai');
    expect(readUs('Sharjah').location).toBe('Sharjah');
  });

  it('defaults to Dubai when the product has no location', () => {
    expect(readUs(null).location).toBe('Dubai');
  });
});

describe('template compatibility rows', () => {
  const rows = (format: 'us' | 'de') => {
    const buf = new TemplateGeneratorService().generateSingleTemplate(
      [product('Dubai')],
      format,
      (_p, f) =>
        f === 'us'
          ? {
              payload: {
                compatibleProducts: [
                  {
                    compatibilityProperties: [
                      { name: 'Make', value: 'BMW' },
                      { name: 'Model', value: 'X5' },
                      { name: 'Year', value: '2014' },
                    ],
                  },
                ],
              },
            }
          : { gap: 'marketplace_unsupported' },
    );
    const book = XLSX.read(buf, { type: 'buffer' });
    return XLSX.utils
      .sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
      .filter((r) => r.includes('Compatibility'))
      .map((r) => r.filter(Boolean));
  };

  it('writes one Compatibility row per vehicle year', () => {
    expect(rows('us')).toEqual([['Compatibility', 'Year=2014|Make=BMW|Model=X5']]);
  });

  it('writes none for a site without fitment support', () => {
    expect(rows('de')).toEqual([]);
  });
});
