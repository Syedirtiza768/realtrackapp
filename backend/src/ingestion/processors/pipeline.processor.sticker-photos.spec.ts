import { PipelineProcessor } from './pipeline.processor.js';

const STICKER = 'https://x/LO329002_01.jpg';
const BY_NAME = 'https://x/8K0831401G_01.jpg';

function setup(options: {
  found?: Map<string, string[]>;
  error?: Error;
  chosen?: string[];
  photo?: string;
}) {
  const listings = [
    {
      id: '1',
      customLabelSku: 'BU1-21823',
      cManufacturerPartNumber: 'L0329002',
      itemPhotoUrl: options.photo ?? '',
    },
    {
      id: '2',
      customLabelSku: 'BU1-21741',
      cManufacturerPartNumber: '8K0831401G',
      itemPhotoUrl: '',
    },
  ];
  const products = listings.map((l) => ({
    sku: l.customLabelSku,
    mpn: l.cManufacturerPartNumber,
    imageUrls: [] as string[],
  }));
  const update = jest.fn();
  const find = options.error
    ? jest.fn().mockRejectedValue(options.error)
    : jest.fn().mockResolvedValue(
        options.found ??
          new Map([
            ['BU1-21823', [STICKER]],
            ['BU1-21741', [STICKER]],
          ]),
      );
  const processor = Object.assign(Object.create(PipelineProcessor.prototype), {
    logger: { log: jest.fn(), warn: jest.fn() },
    jobRepo: {
      findOneBy: async () => ({ stageDetails: {} }),
      query: async () => (options.chosen ?? []).map((sku) => ({ sku })),
      update,
    },
    listingRepo: { find: async () => listings, save: jest.fn() },
    productRepo: { find: async () => products, save: jest.fn() },
    imageDriveService: {
      findByPartNumbers: async () => ({ '8k0831401g': [{ cdnUrl: BY_NAME }] }),
    },
    stickerPhotos: { find },
  });
  return {
    listings,
    products,
    update,
    find,
    run: () => processor.syncPipelineImageDrive('job') as Promise<void>,
  };
}

describe('syncPipelineImageDrive with sticker SKUs', () => {
  it('uses the sticker only where no folder name matches', async () => {
    const t = setup({});
    await t.run();
    expect(t.listings.map((l) => l.itemPhotoUrl)).toEqual([STICKER, BY_NAME]);
    expect(t.products.map((p) => p.imageUrls)).toEqual([[STICKER], [BY_NAME]]);
    expect(t.update.mock.calls[0][1].stageDetails.imageDrive).toMatchObject({
      matchedPartNumbers: 1,
      matchedListings: 2,
      matchedBySticker: 1,
    });
  });

  it('still matches folder names when the sticker lookup fails', async () => {
    const t = setup({ error: new Error('down') });
    await t.run();
    expect(t.listings.map((l) => l.itemPhotoUrl)).toEqual(['', BY_NAME]);
  });

  it('leaves rows alone whose photos were chosen in an Image Drive sheet, or that have a photo', async () => {
    const chosen = setup({ chosen: ['BU1-21823'] });
    await chosen.run();
    expect(chosen.listings[0].itemPhotoUrl).toBe('');
    expect(
      chosen.find.mock.calls[0][0].map((w: { sku: string }) => w.sku),
    ).toEqual(['BU1-21741']);
    const own = setup({ photo: 'https://x/own.jpg' });
    await own.run();
    expect(own.listings[0].itemPhotoUrl).toBe('https://x/own.jpg');
  });
});
