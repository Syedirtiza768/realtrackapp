import { EbayTaxonomyApiService } from './ebay-taxonomy-api.service.js';

function build() {
  const auth = {
    getApplicationToken: jest.fn().mockResolvedValue('app-token'),
    invalidateApplicationToken: jest.fn(),
    getApiConfig: jest
      .fn()
      .mockReturnValue({ baseUrl: 'https://api.ebay.com' }),
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const cache = {};
  const svc = new EbayTaxonomyApiService(
    auth as never,
    config as never,
    cache as never,
  );
  const get = jest.fn();
  (svc as unknown as { http: { get: jest.Mock } }).http = { get } as never;
  return { svc, get, auth };
}

describe('EbayTaxonomyApiService caching', () => {
  it('asks eBay for a marketplace tree id once', async () => {
    const { svc, get } = build();
    get.mockResolvedValue({ data: { categoryTreeId: '3' } });

    const ids = await Promise.all([
      svc.getDefaultCategoryTreeId('EBAY_GB'),
      svc.getDefaultCategoryTreeId('EBAY_GB'),
    ]);
    ids.push(await svc.getDefaultCategoryTreeId('EBAY_GB'));

    expect(ids).toEqual(['3', '3', '3']);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('serves repeat item-aspect lookups for a category from the cache', async () => {
    const { svc, get } = build();
    get.mockResolvedValue({
      data: { aspects: [{ localizedAspectName: 'Size' }] },
    });

    const first = await svc.getItemAspectsForCategory('15687', '0');
    first.push({ localizedAspectName: 'Edited by caller' } as never);
    const second = await svc.getItemAspectsForCategory('15687', '0');
    await svc.getItemAspectsForCategory('57990', '0');

    expect(second).toEqual([{ localizedAspectName: 'Size' }]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('pauses Taxonomy calls after a 429 instead of retrying straight away', async () => {
    const { svc, get } = build();
    get.mockRejectedValueOnce({ response: { status: 429, headers: {} } });

    await expect(
      svc.getItemAspectsForCategory('15687', '0'),
    ).rejects.toBeDefined();
    await expect(svc.getItemAspectsForCategory('15687', '0')).rejects.toThrow(
      /cooling down/,
    );
    expect(get).toHaveBeenCalledTimes(1);
  });
});
