import { FolderStickersService } from './folder-stickers.service.js';
import type { PhotoFacts } from './photo-facts.js';

const facts = [{ sku: 'BU1-21823' }, { sku: null }] as PhotoFacts[];

describe('FolderStickersService.saveFacts', () => {
  it('gives the photos to pipeline rows once their sticker is read', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const fillMissing = jest.fn().mockResolvedValue(1);
    await new FolderStickersService(
      { query } as never,
      { fillMissing } as never,
    ).saveFacts('f', ['p'], facts);
    expect(query.mock.calls[0][1]).toEqual([
      'f',
      ['p'],
      JSON.stringify(facts),
      ['BU1-21823'],
    ]);
    expect(fillMissing).toHaveBeenCalledWith(['BU1-21823']);
    expect(query.mock.invocationCallOrder[0]).toBeLessThan(
      fillMissing.mock.invocationCallOrder[0],
    );
  });

  it('keeps the reading when the photos cannot be attached', async () => {
    const service = new FolderStickersService(
      { query: jest.fn().mockResolvedValue([]) } as never,
      { fillMissing: jest.fn().mockRejectedValue(new Error('down')) } as never,
    );
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
    await expect(service.saveFacts('f', ['p'], facts)).resolves.toBeUndefined();
  });
});
