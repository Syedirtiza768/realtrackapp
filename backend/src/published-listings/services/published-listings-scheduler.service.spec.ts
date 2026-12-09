describe('PublishedListingsSchedulerService', () => {
  const OLD_ENV = process.env;

  afterEach(() => {
    process.env = OLD_ENV;
    jest.resetModules();
  });

  async function load(env: Record<string, string>) {
    process.env = { ...OLD_ENV, ...env };
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PublishedListingsSchedulerService } = require(
      './published-listings-scheduler.service.js',
    ) as typeof import('./published-listings-scheduler.service.js');
    const locks: string[] = [];
    const leader = {
      runIfLeader: jest.fn(
        async (name: string, ttl: number, fn: () => Promise<void>) => {
          locks.push(`${name}:${ttl}`);
          await fn();
          return true;
        },
      ),
    };
    const accountRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 'a1', organizationId: 'o1', connectionStatus: 'active' },
      ]),
    };
    const sync = { enqueueSync: jest.fn().mockResolvedValue({}) };
    const svc = new PublishedListingsSchedulerService(
      accountRepo as never,
      sync as never,
      leader as never,
    );
    return { svc, locks, sync };
  }

  it('uses a separate lock per mode so same-minute schedules both run', async () => {
    const { svc, locks, sync } = await load({
      PUBLISHED_LISTINGS_SYNC_CRON: '0 3 * * 0',
      PUBLISHED_LISTINGS_FULL_SYNC_CRON: '0 3 * * 0',
    });

    await svc.scheduleDeltaSync();
    await svc.scheduleFullSync();

    expect(locks).toEqual([
      'published-listings-sync-delta:720',
      'published-listings-sync-full:720',
    ]);
    expect(sync.enqueueSync.mock.calls.map((c) => c[0].syncMode)).toEqual([
      'delta',
      'full',
    ]);
  });

  it('skips a schedule set to off', async () => {
    const { svc, sync } = await load({
      PUBLISHED_LISTINGS_SYNC_CRON: 'off',
      PUBLISHED_LISTINGS_FULL_SYNC_CRON: '0 2 * * *',
    });

    await svc.scheduleDeltaSync();
    await svc.scheduleFullSync();

    expect(sync.enqueueSync.mock.calls.map((c) => c[0].syncMode)).toEqual([
      'full',
    ]);
  });
});
