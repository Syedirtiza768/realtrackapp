import { StoreListSpecificsService } from './store-list-specifics.service.js';

const aspect = (
  name: string,
  aspectRequired: boolean,
  aspectUsage = 'RECOMMENDED',
) => ({
  localizedAspectName: name,
  aspectConstraint: { aspectRequired, aspectUsage },
});

describe('StoreListSpecificsService', () => {
  const store = new Map<string, { value: string; ttl: number }>();
  const redis = {
    mget: jest.fn((keys: string[]) =>
      Promise.resolve(keys.map((k) => store.get(k)?.value ?? null)),
    ),
    set: jest.fn((k: string, value: string, _: string, ttl: number) => {
      store.set(k, { value, ttl });
      return Promise.resolve('OK');
    }),
    ttl: jest.fn((k: string) => Promise.resolve(store.get(k)?.ttl ?? -2)),
  };
  const getItemAspectsForCategory = jest.fn();
  const query = jest.fn();
  let service: StoreListSpecificsService;

  beforeEach(() => {
    store.clear();
    jest.clearAllMocks();
    getItemAspectsForCategory
      .mockReset()
      .mockResolvedValue([
        aspect('Brand', true),
        aspect('Color', false),
        aspect('Warranty', false, 'OPTIONAL'),
      ]);
    service = new StoreListSpecificsService(
      { query } as never,
      { getItemAspectsForCategory } as never,
      null as never,
      redis as never,
    );
  });

  it('asks eBay once per category and then answers from Redis, also after a restart', async () => {
    const first = await service.wanted(['33640', '33640', 'none', '33710']);
    expect(first.waiting).toBe(0);
    expect(first.known.get('33640')).toEqual({
      required: ['Brand'],
      recommended: ['Color'],
    });
    expect(getItemAspectsForCategory).toHaveBeenCalledTimes(2);
    const restarted = new StoreListSpecificsService(
      { query } as never,
      { getItemAspectsForCategory } as never,
      null as never,
      redis as never,
    );
    expect((await restarted.wanted(['33710'])).known.size).toBe(1);
    expect(getItemAspectsForCategory).toHaveBeenCalledTimes(2);
    for (const { ttl } of store.values())
      expect(ttl).toBeGreaterThanOrEqual(30 * 86_400);
  });

  it('does not hold the export for a slow eBay, and keeps fetching behind it', async () => {
    let release = () => {};
    const slow = new Promise<void>((done) => (release = done));
    getItemAspectsForCategory.mockImplementation(async () => {
      await slow;
      return [aspect('Brand', true)];
    });
    service.waitMs = 20;
    expect(await service.wanted(['1', '2'])).toEqual({
      known: new Map(),
      waiting: 2,
    });
    // One at a time, so publishing is not crowded out.
    expect(getItemAspectsForCategory).toHaveBeenCalledTimes(1);
    release();
    service.waitMs = 1000;
    expect(await service.wanted(['1', '2'])).toMatchObject({ waiting: 0 });
    expect(getItemAspectsForCategory).toHaveBeenCalledTimes(2);
  });

  it('gives no hints when eBay fails, stops after five failures, and tries again next time', async () => {
    getItemAspectsForCategory.mockRejectedValue(new Error('429'));
    const ids = Array.from({ length: 20 }, (_, i) => String(100 + i));
    expect(await service.wanted(ids)).toEqual({
      known: new Map(),
      waiting: 0,
    });
    expect(getItemAspectsForCategory).toHaveBeenCalledTimes(5);
    getItemAspectsForCategory.mockResolvedValue([aspect('Brand', true)]);
    expect((await service.wanted(ids)).known.size).toBe(20);
  });

  it('remembers numbers that are no Motors category, and goes on past them', async () => {
    getItemAspectsForCategory.mockImplementation((id: string) =>
      Number(id) < 108
        ? Promise.reject(
            Object.assign(new Error('400'), { response: { status: 400 } }),
          )
        : Promise.resolve([aspect('Brand', true)]),
    );
    const ids = Array.from({ length: 10 }, (_, i) => String(100 + i));
    const { known } = await service.wanted(ids);
    expect(known.size).toBe(10);
    expect(known.get('100')).toEqual({ required: [], recommended: [] });
    await service.wanted(ids);
    expect(getItemAspectsForCategory).toHaveBeenCalledTimes(10);
  });

  it('works without Redis answers', async () => {
    redis.mget.mockRejectedValueOnce(new Error('down'));
    redis.mget.mockRejectedValueOnce(new Error('down'));
    expect((await service.wanted(['33640'])).known.size).toBe(0);
  });

  it('fetches what the lists need at night, and only what is missing or about to expire', async () => {
    query.mockResolvedValue([{ id: '1' }, { id: '2' }, { id: '3' }]);
    store.set('store-lists:specifics:1', { value: '{}', ttl: 20 * 86_400 });
    store.set('store-lists:specifics:2', { value: '{}', ttl: 3600 });
    await service.fetchAll();
    expect(
      getItemAspectsForCategory.mock.calls.map((c: unknown[]) => c[0]),
    ).toEqual(['2', '3']);
  });
});
