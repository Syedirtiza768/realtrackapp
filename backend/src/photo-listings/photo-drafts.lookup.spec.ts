import type { ConfigService } from '@nestjs/config';
import type { AnthropicService } from '../common/anthropic/anthropic.service.js';
import type { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import type { StorageService } from '../storage/storage.service.js';
import type { FolderStickersService } from './folder-stickers.service.js';
import { PhotoDraftsService } from './photo-drafts.service.js';
import type { PhotoFacts } from './photo-facts.js';
import type { PhotoListingsService } from './photo-listings.service.js';
import type { SheetDraft } from './sheet-draft.js';

const fact = { sku: 'BU1-1', photoIds: ['p1'], stickerNumber: '2751204', markedNumber: null, otherNumbers: [], problems: [] } as unknown as PhotoFacts;
const row = (marketAt: string | null) =>
  ({ item: { sku: 'BU1-1', photoIds: ['p1'], partNumber: '2751204' }, market: [], checks: [], marketAt }) as unknown as SheetDraft;

describe('eBay lookups of the sheet rows', () => {
  const run = async (marketAt: string | null, asked: boolean, canSearch = true) => {
    const lookUp = jest.fn().mockResolvedValue({ listings: [], specifics: {}, asked });
    const service = new PhotoDraftsService(
      { get: (_: string, standard?: unknown) => standard } as unknown as ConfigService,
      {} as FolderStickersService,
      { lookUp, canSearch: () => Promise.resolve(canSearch) } as unknown as PhotoListingsService,
      { isConfigured: () => true } as unknown as AnthropicService,
      {} as StorageService,
      {} as EbayTaxonomyApiService,
    ) as unknown as {
      drafts(n: string, f: PhotoFacts[], b: SheetDraft[]): Promise<SheetDraft[] | null>;
      draft: jest.Mock;
    };
    service.draft = jest.fn().mockResolvedValue({ made: true });
    return { lookUp, rows: await service.drafts('2751204', [fact], [row(marketAt)]) };
  };

  it('keeps a row whose number was looked up', async () => {
    const { lookUp, rows } = await run('2026-12-30T10:00:00Z', true);
    expect(lookUp).not.toHaveBeenCalled();
    expect(rows?.[0].marketAt).toBe('2026-12-30T10:00:00Z');
  });

  it('looks a number up when the row on record never was', async () => {
    const { lookUp, rows } = await run(null, true);
    expect(lookUp).toHaveBeenCalledWith('2751204');
    expect(rows).toEqual([{ made: true }]);
  });

  it('does not take a failed search for a number without listings', async () => {
    await expect(run(null, false)).rejects.toThrow('eBay did not answer');
  });

  it('waits for tomorrow when the searches of today ran out', async () => {
    expect((await run(null, false, false)).rows).toBeNull();
  });
});
