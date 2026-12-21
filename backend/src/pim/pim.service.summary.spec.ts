import type { PimSummary } from './pim-analysis.js';

jest.mock('./pim-catalog-sync.js', () => ({
  ...jest.requireActual<object>('./pim-catalog-sync.js'),
  syncCatalogToPim: jest.fn(),
}));
jest.mock('./pim-sources.js', () => ({
  ...jest.requireActual<object>('./pim-sources.js'),
  refreshPimSourcesInChunks: jest.fn(),
}));
jest.mock('./pim-analysis.js', () => ({
  ...jest.requireActual<object>('./pim-analysis.js'),
  runPimAnalysis: jest.fn(),
}));

import { runPimAnalysis } from './pim-analysis.js';
import { syncCatalogToPim } from './pim-catalog-sync.js';
import { refreshPimSourcesInChunks } from './pim-sources.js';
import { PimService } from './pim.service.js';

const bySource: PimSummary['sources'] = [
  {
    source: 'csku',
    products: 2,
    units: 3,
    value: 40,
    ready: 1,
    blocked: 0,
    avgQuality: 90,
  },
];
const summary = {
  generatedAt: '2026-12-21T02:22:06.955Z',
  products: 2,
  sources: bySource,
} as PimSummary;
const catalogSync = { added: 162, updated: 4 };
const refreshStats = { catalog: 50522, listing: 108181, record: 43624 };

/** Answers each query by the first matching fragment; anything else is []. */
const fakeDb = (answers: Array<[string, unknown[]]>) => {
  const query = jest.fn((sql: string) =>
    Promise.resolve(answers.find(([part]) => sql.includes(part))?.[1] ?? []),
  );
  const runner = {
    connect: jest.fn(),
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    rollbackTransaction: jest.fn(),
    release: jest.fn().mockResolvedValue(undefined),
    isTransactionActive: false,
    query,
  };
  return { query, createQueryRunner: () => runner };
};

const storedSummary = (query: jest.Mock) => {
  const call = query.mock.calls.find(
    ([sql]) =>
      String(sql).includes(`status = 'completed'`) &&
      String(sql).includes('summary = $5'),
  ) as [string, unknown[]] | undefined;
  return JSON.parse(String(call?.[1][4])) as Record<string, unknown>;
};

describe('PIM summary "sources"', () => {
  it('a run with a source refresh keeps the by-source list and stores the refresh counts apart', async () => {
    jest.mocked(syncCatalogToPim).mockResolvedValue(catalogSync as never);
    jest
      .mocked(refreshPimSourcesInChunks)
      .mockResolvedValue(refreshStats as never);
    jest.mocked(runPimAnalysis).mockResolvedValue({
      productCount: 2,
      issueCount: 0,
      suggestionCount: 0,
      summary,
    });
    const db = fakeDb([['pg_try_advisory_xact_lock', [{ locked: true }]]]);
    const service = new PimService(db as never, {} as never);
    const minFree = process.env.PIM_MIN_FREE_DISK_GB;
    process.env.PIM_MIN_FREE_DISK_GB = '0';
    try {
      await (
        service as unknown as {
          executeAnalysis(id: string, refresh: boolean): Promise<void>;
        }
      ).executeAnalysis('run-1', true);
    } finally {
      if (minFree === undefined) delete process.env.PIM_MIN_FREE_DISK_GB;
      else process.env.PIM_MIN_FREE_DISK_GB = minFree;
    }

    expect(storedSummary(db.query)).toEqual({
      ...summary,
      catalogSync,
      sourceRefresh: refreshStats,
    });
  });

  it('overview gives a list for runs stored while the counts overwrote it', async () => {
    const db = fakeDb([
      [
        'SELECT id, summary',
        [{ id: '1', summary: { ...summary, sources: refreshStats } }],
      ],
      ['count(*)::int AS n FROM pim_products', [{ n: 2 }]],
    ]);
    const { summary: read } = await new PimService(
      db as never,
      {} as never,
    ).overview();
    expect(read?.sources).toEqual([]);
    expect(read).toMatchObject({ products: 2, sourceRefresh: refreshStats });
  });

  it('overview returns a good summary unchanged, and null before the first run', async () => {
    const products: [string, unknown[]] = [
      'count(*)::int AS n FROM pim_products',
      [{ n: 2 }],
    ];
    const good = fakeDb([
      ['SELECT id, summary', [{ id: '1', summary }]],
      products,
    ]);
    expect(
      (await new PimService(good as never, {} as never).overview()).summary,
    ).toEqual(summary);
    const none = fakeDb([products]);
    expect(
      (await new PimService(none as never, {} as never).overview()).summary,
    ).toBeNull();
  });
});
