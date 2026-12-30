import { mergeIntoActiveListings } from './listing-sku.util';

function repo(active: object[]) {
  const builder = {
    select: () => builder,
    where: () => builder,
    getMany: () => Promise.resolve(active),
  };
  return { createQueryBuilder: () => builder, update: jest.fn() };
}

describe('mergeIntoActiveListings', () => {
  it('updates the existing listing instead of adding a second one, without wiping or unpublishing it', async () => {
    const listings = repo([
      {
        id: 'a',
        customLabelSku: 'AB-1',
        marketplace: null,
        organizationId: 'org',
      },
    ]);
    const toInsert = await mergeIntoActiveListings(listings as never, [
      {
        customLabelSku: ' ab-1 ',
        organizationId: 'org',
        title: 'New title',
        description: '',
        status: 'draft',
      },
    ]);
    expect(toInsert).toEqual([]);
    expect(listings.update).toHaveBeenCalledWith('a', { title: 'New title' });
  });

  it('inserts one row per SKU and marketplace and keeps rows without a SKU', async () => {
    const listings = repo([
      { id: 'a', customLabelSku: 'AB-1', marketplace: 'US' },
    ]);
    const toInsert = await mergeIntoActiveListings(listings as never, [
      { customLabelSku: 'AB-1', title: 'first' },
      { customLabelSku: 'ab-1', title: 'last' },
      { title: 'no sku' },
    ]);
    expect(toInsert.map((row) => row.title)).toEqual(['last', 'no sku']);
    expect(listings.update).not.toHaveBeenCalled();
  });

  it('never writes another organization listing', async () => {
    const listings = repo([
      {
        id: 'a',
        customLabelSku: 'AB-1',
        marketplace: null,
        organizationId: 'other',
      },
    ]);
    const toInsert = await mergeIntoActiveListings(listings as never, [
      { customLabelSku: 'AB-1', organizationId: 'org', title: 't' },
    ]);
    expect(toInsert).toEqual([]);
    expect(listings.update).not.toHaveBeenCalled();
  });
});
