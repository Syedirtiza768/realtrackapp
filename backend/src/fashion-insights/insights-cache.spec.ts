import { InsightsCache } from './insights-cache.js';

describe('InsightsCache', () => {
  let now = 0;
  const make = (max?: number) =>
    new InsightsCache<string>(100, 1000, max, () => now);
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    now = 0;
  });

  it('computes once while fresh and shares simultaneous requests', async () => {
    const cache = make();
    const compute = jest.fn(() => Promise.resolve('a'));
    expect(
      await Promise.all([cache.get('k', compute), cache.get('k', compute)]),
    ).toEqual(['a', 'a']);
    now = 99;
    expect(await cache.get('k', compute)).toBe('a');
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('serves a stale value at once and refreshes behind it', async () => {
    const cache = make();
    await cache.get('k', () => Promise.resolve('old'));
    now = 500;
    expect(await cache.get('k', () => Promise.resolve('new'))).toBe('old');
    await flush();
    expect(await cache.get('k', () => Promise.resolve('unused'))).toBe('new');
  });

  it('waits for a new value once the old one is too old', async () => {
    const cache = make();
    await cache.get('k', () => Promise.resolve('old'));
    now = 1000;
    expect(await cache.get('k', () => Promise.resolve('new'))).toBe('new');
  });

  it('keeps the old value when a background refresh fails', async () => {
    const cache = make();
    await cache.get('k', () => Promise.resolve('old'));
    now = 500;
    const fail = () => Promise.reject(new Error('db'));
    expect(await cache.get('k', fail)).toBe('old');
    await flush();
    expect(await cache.get('k', fail)).toBe('old');
  });

  it('does not store a result computed before clear()', async () => {
    const cache = make();
    let release: (value: string) => void = () => undefined;
    const slow = cache.get('k', () => new Promise((r) => (release = r)));
    cache.clear();
    release('before sync');
    expect(await slow).toBe('before sync');
    expect(await cache.get('k', () => Promise.resolve('after sync'))).toBe(
      'after sync',
    );
  });

  it('keeps keys apart and drops the oldest entry past the limit', async () => {
    const cache = make(2);
    for (const key of ['a', 'b', 'c'])
      await cache.get(key, () => Promise.resolve(key));
    const compute = jest.fn(() => Promise.resolve('again'));
    expect(await cache.get('c', compute)).toBe('c');
    expect(await cache.get('a', compute)).toBe('again');
    expect(compute).toHaveBeenCalledTimes(1);
  });
});
