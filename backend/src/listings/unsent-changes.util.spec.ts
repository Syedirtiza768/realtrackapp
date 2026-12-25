import { findUnsentChanges, type LiveListingRow } from './unsent-changes.util';

const row = (over: Partial<LiveListingRow> = {}): LiveListingRow => ({
  storeId: 's1',
  storeName: 'Store',
  marketplaceId: 'EBAY_MOTORS_US',
  itemId: '1',
  title: 'Range Rover1 Control Arm',
  price: '29.98',
  ...over,
});
const saved = {
  title: 'Range Rover Control Arm',
  price: '29.98',
  marketplace: 'US',
};

describe('findUnsentChanges', () => {
  it('flags a title changed back after it was published', () => {
    expect(findUnsentChanges(saved, [row()])).toEqual([
      {
        storeId: 's1',
        storeName: 'Store',
        itemId: '1',
        title: {
          saved: 'Range Rover Control Arm',
          onEbay: 'Range Rover1 Control Arm',
        },
      },
    ]);
  });

  it('flags a price that differs', () => {
    const [change] = findUnsentChanges({ ...saved, price: '29.99' }, [
      row({ title: saved.title }),
    ]);
    expect(change.price).toEqual({ saved: 29.99, onEbay: 29.98 });
  });

  it('is quiet when eBay already has the saved values', () => {
    expect(findUnsentChanges(saved, [row({ title: saved.title })])).toEqual([]);
  });

  it('leaves out stores on another marketplace', () => {
    expect(
      findUnsentChanges(saved, [row({ marketplaceId: 'EBAY_AU' })]),
    ).toEqual([]);
  });
});
