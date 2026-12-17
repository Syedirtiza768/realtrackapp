import { FashionInsightsSyncService } from './fashion-insights-sync.service';

const CAP_MESSAGE =
  'This call resulted in 3000 records, but only 3000 results are supported at a time because of operational constraints. Please change the time criteria to get smaller complete result set.';
const HOUR = 60 * 60 * 1000;

type Window = { startFrom?: Date; startTo?: Date; page?: number };

function makeService(detailFails: (w: Window) => boolean) {
  const detailCalls: Array<{ from: number; to: number }> = [];
  const trading = {
    getSellerEventsXml: jest.fn().mockResolvedValue(''),
    getSellerListDetailXml: jest.fn(async (_storeId: string, w: Window) => {
      if (w.startFrom && w.startTo) {
        detailCalls.push({ from: w.startFrom.getTime(), to: w.startTo.getTime() });
        if (detailFails(w)) throw new Error(CAP_MESSAGE);
      }
      return { xml: '', totalPages: 1 };
    }),
  };
  const service = new FashionInsightsSyncService(
    trading as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const applyChanges = (from: Date, to: Date) =>
    (service as unknown as {
      applyChanges: (s: string, st: string, f: Date, t: Date) => Promise<number>;
    }).applyChanges('artistichaulusa', 'store-1', from, to);
  return { trading, detailCalls, applyChanges };
}

describe('FashionInsightsSyncService record-cap handling', () => {
  it('halves a window eBay refuses for holding more than 3000 listings', async () => {
    // Any window longer than 3 hours is refused, as with a busy bulk-publish day.
    const { detailCalls, applyChanges } = makeService(
      (w) => (w.startTo!.getTime() - w.startFrom!.getTime()) > 3 * HOUR,
    );
    const from = new Date('2026-12-15T16:20:00Z');
    const to = new Date('2026-12-16T16:20:00Z');

    await expect(applyChanges(from, to)).resolves.toBe(0);

    // Every accepted window is at most 3 hours and together they cover the whole range.
    const accepted = detailCalls.filter((c) => c.to - c.from <= 3 * HOUR);
    const covered = accepted.reduce((sum, c) => sum + (c.to - c.from), 0);
    expect(covered).toBe(to.getTime() - from.getTime());
    expect(accepted.every((c) => c.from >= from.getTime() && c.to <= to.getTime())).toBe(true);
  });

  it('keeps splitting a burst that only fits in windows of two minutes', async () => {
    // A bulk revise run: more than 3000 changes in any window longer than 2 minutes.
    const { detailCalls, applyChanges } = makeService(
      (w) => (w.startTo!.getTime() - w.startFrom!.getTime()) > 2 * 60_000,
    );
    const from = new Date('2026-12-15T16:20:00Z');
    const to = new Date('2026-12-16T16:20:00Z');

    await expect(applyChanges(from, to)).resolves.toBe(0);

    const accepted = detailCalls.filter((c) => c.to - c.from <= 2 * 60_000);
    const covered = accepted.reduce((sum, c) => sum + (c.to - c.from), 0);
    expect(covered).toBe(to.getTime() - from.getTime());
  });

  it('halves a window whose Trading call timed out', async () => {
    const detailCalls: Array<{ from: number; to: number }> = [];
    const trading = {
      getSellerEventsXml: jest.fn().mockResolvedValue(''),
      getSellerListDetailXml: jest.fn(async (_s: string, w: Window) => {
        if (w.startFrom && w.startTo) {
          const span = w.startTo.getTime() - w.startFrom.getTime();
          detailCalls.push({ from: w.startFrom.getTime(), to: w.startTo.getTime() });
          if (span > 3 * HOUR) throw new Error('timeout of 60000ms exceeded');
        }
        return { xml: '', totalPages: 1 };
      }),
    };
    const service = new FashionInsightsSyncService(trading as never, {} as never, {} as never, {} as never, {} as never);
    const from = new Date('2026-12-16T16:20:00Z');
    const to = new Date('2026-12-17T16:20:00Z');
    await expect(
      (service as unknown as { applyChanges: (s: string, st: string, f: Date, t: Date) => Promise<number> })
        .applyChanges('artistichaulusa', 'store-1', from, to),
    ).resolves.toBe(0);
    const accepted = detailCalls.filter((c) => c.to - c.from <= 3 * HOUR);
    expect(accepted.reduce((s, c) => s + (c.to - c.from), 0)).toBe(to.getTime() - from.getTime());
  });

  it('rethrows other eBay errors without splitting the window', async () => {
    const { trading, applyChanges } = makeService(() => false);
    trading.getSellerListDetailXml.mockImplementation(async (_s: string, w: Window) => {
      if (w.startFrom && w.startTo) throw new Error('Auth token is invalid');
      return { xml: '', totalPages: 1 };
    });
    await expect(
      applyChanges(new Date('2026-12-15T16:20:00Z'), new Date('2026-12-16T16:20:00Z')),
    ).rejects.toThrow('Auth token is invalid');
    expect(trading.getSellerListDetailXml).toHaveBeenCalledTimes(1);
  });
});
