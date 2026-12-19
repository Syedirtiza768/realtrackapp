import { EbayVinSearchService } from './ebay-vin-search.service.js';
import type { VinDecodeResult } from './vin-decode.service.js';

const decoded = {
  vin: '1HGCM82633A004352',
  year: '2003',
  make: 'Honda',
  model: 'Accord',
  trim: 'EX',
} as unknown as VinDecodeResult;

function service(itemSummaries: unknown[]) {
  const browseApi = { search: jest.fn().mockResolvedValue({ itemSummaries }) };
  return { svc: new EbayVinSearchService(browseApi as never), browseApi };
}

describe('EbayVinSearchService', () => {
  it('returns eBay items as external reference rows (nothing is saved)', async () => {
    const { svc, browseApi } = service([
      {
        itemId: 'v1|123|0',
        title: 'Alternator 03 Accord',
        itemWebUrl: 'https://www.ebay.com/itm/123',
        price: { value: '89.50' },
        categories: [{ categoryId: '33555', categoryName: 'Alternators' }],
        image: { imageUrl: 'https://i.ebayimg.com/x.jpg' },
        conditionId: '3000',
      },
    ]);
    const rows = await svc.search(decoded.vin, decoded);
    expect(browseApi.search).toHaveBeenCalledWith(
      expect.objectContaining({ q: '2003 Honda Accord EX parts', categoryIds: '6000' }),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'ebay:v1|123|0',
        source: 'ebay_browse',
        status: 'external',
        externalUrl: 'https://www.ebay.com/itm/123',
        customLabelSku: 'EBAY-v1|123|0',
        startPriceNum: 89.5,
        categoryName: 'Alternators',
      }),
    ]);
    // The service has no repository at all, so it cannot write listing_records.
    expect(Object.keys(svc)).not.toContain('listingRepo');
  });

  it('answers a repeat lookup of the same VIN from memory', async () => {
    const { svc, browseApi } = service([{ itemId: 'a', title: 't' }]);
    await svc.search(decoded.vin, decoded);
    await svc.search(decoded.vin.toLowerCase(), decoded);
    expect(browseApi.search).toHaveBeenCalledTimes(1);
  });

  it('returns no rows when the vehicle has no make/model', async () => {
    const { svc, browseApi } = service([]);
    const rows = await svc.search('X', { vin: 'X' } as unknown as VinDecodeResult);
    expect(rows).toEqual([]);
    expect(browseApi.search).not.toHaveBeenCalled();
  });

  it('returns no rows (not an error) when eBay fails', async () => {
    const browseApi = { search: jest.fn().mockRejectedValue(new Error('429')) };
    const svc = new EbayVinSearchService(browseApi as never);
    await expect(svc.search(decoded.vin, decoded)).resolves.toEqual([]);
  });
});
