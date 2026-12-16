import { ServiceUnavailableException } from '@nestjs/common';
import { EbayTradingQuotaService } from './ebay-trading-quota.service.js';

describe('EbayTradingQuotaService', () => {
  const originalFetch = global.fetch;
  const auth = {
    getApplicationToken: jest.fn().mockResolvedValue('app-token'),
    getApiConfig: jest
      .fn()
      .mockReturnValue({ baseUrl: 'https://api.ebay.com' }),
  };
  let service: EbayTradingQuotaService;

  beforeEach(() => {
    service = new EbayTradingQuotaService(auth as never);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('reads the shared AddFixedPriceItem allowance and reset time', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        rateLimits: [
          {
            resources: [
              {
                name: 'AddFixedPriceItem',
                rates: [
                  {
                    limit: 5_000,
                    remaining: 56,
                    reset: '2026-10-08T07:00:00.000Z',
                  },
                ],
              },
            ],
          },
        ],
      }),
    }) as never;

    await expect(service.getPublishCapacity()).resolves.toEqual({
      limit: 5_000,
      remaining: 56,
      reset: new Date('2026-10-08T07:00:00.000Z'),
    });
  });

  it('reads the AddItem pool separately from the shared pool, from one Analytics call', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        rateLimits: [
          {
            resources: [
              {
                name: 'AddFixedPriceItem',
                rates: [
                  { limit: 5_000, remaining: 0, reset: '2026-12-17T08:00:00.000Z' },
                ],
              },
              {
                name: 'AddItem',
                rates: [
                  {
                    limit: 100_000,
                    remaining: 99_999,
                    reset: '2026-12-17T08:00:00.000Z',
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    await expect(service.getCreateCapacity()).resolves.toEqual({
      limit: 100_000,
      remaining: 99_999,
      reset: new Date('2026-12-17T08:00:00.000Z'),
    });
    await expect(service.getPublishCapacity()).resolves.toMatchObject({
      remaining: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('pauses bulk publishing if eBay does not report a usable allowance', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ rateLimits: [] }),
    }) as never;

    await expect(service.getPublishCapacity()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('reuses one Analytics answer for back-to-back submissions', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        rateLimits: [
          {
            resources: [
              {
                name: 'AddFixedPriceItem',
                rates: [
                  {
                    limit: 5_000,
                    remaining: 4_000,
                    reset: '2026-10-08T07:00:00.000Z',
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    await service.getPublishCapacity();
    const second = await service.getPublishCapacity();

    expect(second.remaining).toBe(4_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
