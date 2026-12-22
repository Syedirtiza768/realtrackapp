import { EbayTradingApiService } from './ebay-trading-api.service.js';

const page = `<?xml version="1.0"?><GetSellerListResponse><Ack>Success</Ack>
<ItemArray><Item><ItemID>1</ItemID><Title>Fuel &amp; Air &quot;Cap&quot;</Title><SKU>B7 / Fuel &amp; Air Power-27</SKU>
<Site>Germany</Site><Quantity>1</Quantity><CurrentPrice currencyID="EUR">10.0</CurrentPrice></Item></ItemArray>
<PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult></GetSellerListResponse>`;

describe('EbayTradingApiService.getSellerList', () => {
  it('decodes the SKU and title and reports the listing site', async () => {
    const service = Object.create(
      EbayTradingApiService.prototype,
    ) as EbayTradingApiService;
    Object.assign(service, {
      logger: { warn: jest.fn() },
      postTradingRequest: jest.fn().mockResolvedValue(page),
    });
    const { items } = await service.getSellerList('store');
    expect(items[0]).toMatchObject({
      sku: 'B7 / Fuel & Air Power-27',
      title: 'Fuel & Air "Cap"',
      site: 'Germany',
      currency: 'EUR',
    });
  });
});
