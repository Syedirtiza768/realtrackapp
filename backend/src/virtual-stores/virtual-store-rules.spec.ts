import {
  applySale,
  availableUnits,
  claimExpiry,
  CLAIM_TTL_DAYS,
  planShrink,
  planSplit,
} from './virtual-store-rules.js';

describe('virtual store rules', () => {
  describe('availableUnits', () => {
    it('is catalog quantity minus held units, never negative', () => {
      expect(availableUnits(5, 3)).toBe(2);
      expect(availableUnits(5, 7)).toBe(0);
      expect(availableUnits(null, 0)).toBe(0);
      expect(availableUnits('4', 1)).toBe(3);
    });
  });

  it('expires a claim after the holding period', () => {
    const from = new Date('2026-12-15T00:00:00Z');
    expect(claimExpiry(from).getTime() - from.getTime()).toBe(
      CLAIM_TTL_DAYS * 24 * 3600 * 1000,
    );
  });

  describe('planSplit', () => {
    it('accepts a split within the claimed units (acceptance case 2)', () => {
      const out = planSplit(3, [], [
        { storeId: 's1', qty: 2 },
        { storeId: 's2', qty: 1 },
      ]);
      expect(out).toEqual({
        split: [
          { storeId: 's1', qty: 2 },
          { storeId: 's2', qty: 1 },
        ],
        total: 3,
      });
    });

    it('refuses a fourth unit anywhere', () => {
      const out = planSplit(
        3,
        [
          { storeId: 's1', qty: 2 },
          { storeId: 's2', qty: 1 },
        ],
        [{ storeId: 's3', qty: 1 }],
      );
      expect('error' in out && out.error).toMatch(/would list 4 units/);
    });

    it('replaces the quantity of a store that is already open', () => {
      const out = planSplit(
        3,
        [
          { storeId: 's1', qty: 2 },
          { storeId: 's2', qty: 1 },
        ],
        [{ storeId: 's1', qty: 1 }],
      );
      expect('total' in out && out.total).toBe(2);
    });

    it('rejects duplicates, zero and more than the eBay cap', () => {
      expect(
        planSplit(20, [], [
          { storeId: 's1', qty: 1 },
          { storeId: 's1', qty: 1 },
        ]),
      ).toHaveProperty('error');
      expect(planSplit(20, [], [{ storeId: 's1', qty: 0 }])).toHaveProperty(
        'error',
      );
      expect(planSplit(20, [], [{ storeId: 's1', qty: 11 }])).toHaveProperty(
        'error',
      );
      expect(planSplit(20, [], [])).toHaveProperty('error');
    });
  });

  describe('planShrink', () => {
    it('takes units from the newest claim first, unlisted units before listings', () => {
      const steps = planShrink(3, [
        {
          id: 'new',
          qtyClaimed: 2,
          listings: [{ id: 'n1', qtyListed: 1 }],
        },
        {
          id: 'old',
          qtyClaimed: 4,
          listings: [
            { id: 'o1', qtyListed: 1 },
            { id: 'o2', qtyListed: 3 },
          ],
        },
      ]);
      expect(steps).toEqual([
        {
          claimId: 'new',
          from: 2,
          to: 0,
          listings: [{ id: 'n1', from: 1, to: 0 }],
        },
        {
          claimId: 'old',
          from: 4,
          to: 3,
          listings: [{ id: 'o2', from: 3, to: 2 }],
        },
      ]);
    });

    it('leaves listings alone when unlisted units cover the cut', () => {
      const steps = planShrink(1, [
        { id: 'c', qtyClaimed: 3, listings: [{ id: 'l', qtyListed: 2 }] },
      ]);
      expect(steps).toEqual([
        { claimId: 'c', from: 3, to: 2, listings: [] },
      ]);
    });

    it('does nothing without excess', () => {
      expect(planShrink(0, [{ id: 'c', qtyClaimed: 1, listings: [] }])).toEqual(
        [],
      );
    });
  });

  describe('applySale (acceptance case 4)', () => {
    it('takes sold units off the claim and the listing', () => {
      expect(applySale({ qtyClaimed: 3, qtySold: 0 }, 2, 1)).toEqual({
        qtyClaimed: 2,
        qtySold: 1,
        listingQty: 1,
        soldOut: false,
      });
    });

    it('marks the claim sold out at zero', () => {
      expect(applySale({ qtyClaimed: 1, qtySold: 2 }, 1, 1)).toEqual({
        qtyClaimed: 0,
        qtySold: 3,
        listingQty: 0,
        soldOut: true,
      });
    });
  });
});
