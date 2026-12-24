import { BadRequestException } from '@nestjs/common';
import { csvCell, PimService } from './pim.service.js';

const fakeDb = (query: jest.Mock) => ({ query }) as never;

async function collect(gen: AsyncGenerator<string>): Promise<string> {
  let out = '';
  for await (const chunk of gen) out += chunk;
  return out;
}

describe('csvCell', () => {
  it('leaves plain text and numbers alone, and blanks nulls', () => {
    expect(csvCell('ABC-1')).toBe('ABC-1');
    expect(csvCell(12.5)).toBe('12.5');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('brake, front')).toBe('"brake, front"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('a\nb')).toBe('"a\nb"');
  });

  it('stops text being read as a spreadsheet formula', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@cmd')).toBe("'@cmd");
  });

  it('writes dates as ISO text and lists as comma-separated text', () => {
    expect(csvCell(new Date('2026-12-14T05:00:00.000Z'))).toBe(
      '2026-12-14T05:00:00.000Z',
    );
    // The comma inside the list is what makes the cell need quoting.
    expect(csvCell(['P1', 'P2'])).toBe('"P1, P2"');
  });
});

describe('PimService.exportRows', () => {
  it('writes the heading and one line per product', async () => {
    const query = jest.fn().mockResolvedValueOnce([
      {
        cursor: 7,
        sku: 'FIAT-1',
        title: 'Door handle, front',
        brand: 'Fiat',
        mpn: '735603387',
        condition: 'used',
        price: 85.85,
        currency: 'USD',
        sellingPrice: 120.5,
        sellingCurrency: 'USD',
        quantity: 1,
        source: 'csku',
        stockSource: 'New vendor',
        categoryId: '179851',
        categoryPath: 'eBay Motors:Door Handles',
        partType: 'Door Handle',
        ebayStatus: 'ready',
        qualityScore: 88,
        imageCount: 3,
        liveListings: 0,
        importedAt: new Date('2026-12-14T05:00:00.000Z'),
        sourceUpdatedAt: null,
        driveDate: '2026-12-13',
        issues: ['few_images'],
      },
    ]);
    const text = await collect(new PimService(fakeDb(query), {} as never).exportRows({}));
    const [heading, line] = text.split('\r\n');
    expect(heading).toBe(
      'SKU,Title,Brand,Part number,Condition,Price,Currency,Selling price,Selling currency,Quantity,Feed,Stock source,eBay category id,Category,Part type,eBay status,Quality,Photos,Live listings,Imported,Source updated,Google Drive date,Findings',
    );
    expect(line).toBe(
      'FIAT-1,"Door handle, front",Fiat,735603387,used,85.85,USD,120.5,USD,1,csku,New vendor,179851,eBay Motors:Door Handles,Door Handle,ready,88,3,0,2026-12-14T05:00:00.000Z,,2026-12-13,few_images',
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('reads in id order from the last id seen', async () => {
    const batch = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        cursor: from + i,
        sku: `S${from + i}`,
        issues: [],
      }));
    const query = jest
      .fn()
      .mockResolvedValueOnce(batch(1, 1000))
      .mockResolvedValueOnce(batch(1001, 1));
    const text = await collect(new PimService(fakeDb(query), {} as never).exportRows({}));
    expect(text.split('\r\n').filter(Boolean)).toHaveLength(1 + 1001);
    expect(query.mock.calls[0][1]).toEqual([0, 1000]);
    expect(query.mock.calls[1][1]).toEqual([1000, 1000]);
    expect(query.mock.calls[1][0]).toContain('ORDER BY p.id LIMIT $2');
  });

  it('checks the filters before anything is written', async () => {
    const query = jest.fn();
    const gen = new PimService(fakeDb(query), {} as never).exportRows({
      createdFrom: '2026-02-30',
    });
    await expect(gen.next()).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('PimService.sellerHubStores', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'store-1',
    store_name: 'BLACKLINEAUTOPARTS',
    status: 'active',
    ebay_marketplace_id: 'EBAY_MOTORS_US',
    is_primary: false,
    account_id: 'acc-1',
    account_display_name: 'BLACKLINEAUTOPARTS',
    connection_status: 'active',
    default_fulfillment_policy_id: '264471251019',
    default_payment_policy_id: '264471151019',
    default_return_policy_id: '264471195019',
    ...over,
  });

  it('lists usable Motors US stores and says why others cannot be used', async () => {
    const query = jest.fn().mockResolvedValueOnce([
      row({}),
      row({ id: 'store-2', store_name: 'Heritage uk', ebay_marketplace_id: 'EBAY_GB' }),
      row({ id: 'store-3', store_name: 'Superior', connection_status: 'reconnect_required' }),
      row({ id: 'store-4', store_name: 'Orphan', account_id: null }),
    ]);
    const stores = await new PimService(fakeDb(query), {} as never).sellerHubStores();
    expect(stores.map((s) => [s.name, s.usable])).toEqual([
      ['BLACKLINEAUTOPARTS', true],
      ['Heritage uk', false],
      ['Superior', false],
      ['Orphan', false],
    ]);
    expect(stores[1].reason).toContain('EBAY_MOTORS_US');
    expect(stores[2].reason).toContain('Reconnect');
    expect(stores[0].defaults).toEqual({
      fulfillment: '264471251019',
      payment: '264471151019',
      return: '264471195019',
    });
  });
});
