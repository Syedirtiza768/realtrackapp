import { photosOfSku, type StickerReading } from './sticker-photos.service.js';

const reading = (over: Partial<StickerReading>): StickerReading => ({
  sku: 'BU1-21823',
  folderId: 'f1',
  numbers: ['L0329002'],
  urls: ['https://x/1.jpg'],
  ...over,
});

describe('photosOfSku', () => {
  // The six folders of the 25 Dec 2026 sheet: [SKU, number in the sheet, numbers in the photos].
  it.each([
    ['BU1-21823', 'L0329002', ['L0329002', '452339']],
    ['BU1-21849', 'A2046860336', ['A2046860336']],
    ['BU1-21879', '25041037', ['025041037']],
    ['BU1-21878', '25041035', ['025041035', '02 5041 035', '02 5041 033']],
    ['BU1-21792', '8334A207ZZ', ['8334A207ZZ']],
    ['BU1-21752', '5C6867233C', ['5C6867233C']],
  ])('finds %s although its folder is misspelled', (sku, number, numbers) => {
    expect(
      photosOfSku({ sku, numbers: [number] }, [reading({ sku, numbers })]),
    ).toEqual(['https://x/1.jpg']);
  });

  it('ignores letter case and spaces in the SKU', () => {
    expect(
      photosOfSku({ sku: ' bu1-21823 ', numbers: ['L0329002'] }, [reading({})]),
    ).toHaveLength(1);
  });

  it('takes nothing when the photos show another part', () => {
    expect(
      photosOfSku({ sku: 'BU1-21823', numbers: ['8R0827280'] }, [reading({})]),
    ).toEqual([]);
  });

  it('takes only the part whose number agrees when a SKU is on two parts', () => {
    const other = reading({
      folderId: 'f2',
      numbers: ['7P0820857'],
      urls: ['https://x/2.jpg'],
    });
    expect(
      photosOfSku({ sku: 'BU1-21823', numbers: ['L0329002'] }, [
        other,
        reading({}),
      ]),
    ).toEqual(['https://x/1.jpg']);
  });

  it('trusts the SKU alone only when it was seen in one folder', () => {
    const bare = reading({ numbers: [] });
    expect(
      photosOfSku({ sku: 'BU1-21823', numbers: ['L0329002'] }, [bare]),
    ).toHaveLength(1);
    expect(
      photosOfSku({ sku: 'BU1-21823', numbers: ['L0329002'] }, [
        bare,
        reading({ folderId: 'f2', numbers: [] }),
      ]),
    ).toEqual([]);
  });

  it('never uses photos of another SKU', () => {
    expect(
      photosOfSku({ sku: 'BU1-21824', numbers: ['L0329002'] }, [reading({})]),
    ).toEqual([]);
  });
});
