import { ListingLocalisationService } from './listing-localisation.service.js';

const product = {
  id: 'p1', sku: 'S1', vertical: null, organizationId: 'org', price: '100', quantity: 2,
  title: 'Audi A6 Front Left Fog Light 8T0941699E OEM Used', description: null,
  brand: 'Audi', mpn: '8T0941699E', oemPartNumber: null, partType: 'Fog Light',
  imageUrls: [], fitmentData: [],
};

const answer = {
  title: 'Audi A6 Nebelscheinwerfer vorne links 8T0941699E Original Gebraucht',
  description: '<p>Gebrauchter originaler Nebelscheinwerfer für vorne links, Teilenummer 8T0941699E. Bitte Bilder vergleichen.</p>',
  partType: 'Nebelscheinwerfer',
};

function setup(rows: Record<string, unknown>[], content: unknown = answer) {
  const builder = (result: unknown) => {
    const qb: Record<string, unknown> = {};
    for (const name of ['where', 'andWhere', 'orderBy']) qb[name] = () => qb;
    qb.getOne = async () => result;
    qb.getMany = async () => result;
    return qb;
  };
  const listingRepo = {
    createQueryBuilder: () => builder(rows),
    create: (value: object) => ({ ...value }),
    save: jest.fn(async (value: object) => ({ id: 'saved', ...value })),
  };
  const productRepo = { createQueryBuilder: () => builder(product) };
  const openAi = { chat: jest.fn(async () => ({ content })) };
  const service = new ListingLocalisationService(
    productRepo as never, listingRepo as never, openAi as never,
    { buildFilter: async () => null } as never,
  );
  return { service, listingRepo, openAi };
}

describe('ListingLocalisationService', () => {
  const user = { id: 'u1' } as never;

  it('creates the German row priced in euros, leaving the US row alone', async () => {
    const us = { id: 'us', marketplace: null, title: 'US title', teamId: 't', origin: 'add_part' };
    const { service, listingRepo } = setup([us]);
    const [result] = await service.localise('S1', ['DE'], user);
    expect(result.status).toBe('created');
    expect(listingRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ marketplace: 'DE', startPriceNum: 92, title: answer.title, status: 'draft' }),
    );
    expect(us.title).toBe('US title');
  });

  it('rewrites an existing row and keeps its price', async () => {
    const de = { id: 'de', marketplace: 'DE', title: 'old', startPriceNum: 50 };
    const { service } = setup([de]);
    const [result] = await service.localise('S1', ['EBAY_DE'], user);
    expect(result).toMatchObject({ status: 'written', listingId: 'de' });
    expect(de).toMatchObject({ title: answer.title, startPriceNum: 50 });
  });

  it('stores nothing when the text keeps failing the checks', async () => {
    const { service, listingRepo, openAi } = setup([], { ...answer, title: 'Audi A6 Front Fog Light 8T0941699E' });
    const [result] = await service.localise('S1', ['DE'], user);
    expect(result.status).toBe('failed');
    expect(openAi.chat).toHaveBeenCalledTimes(3);
    expect(listingRepo.save).not.toHaveBeenCalled();
  });

  it('does not rewrite the US version', async () => {
    await expect(setup([]).service.localise('S1', ['US'], user)).rejects.toThrow('US version');
  });
});
