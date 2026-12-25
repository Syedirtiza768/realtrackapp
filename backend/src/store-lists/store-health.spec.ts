import {
  HEALTH_ACTION_NEEDS,
  HEALTH_FEEDBACK_TEXT,
  healthLevel,
  sharePoints,
  StoreHealthService,
} from './store-health.service.js';
import { HEALTH_ACTIONS } from './store-desk.dto.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const STORE = '22222222-2222-4222-8222-222222222222';
const user = { id: 'u1' } as never;
const ALL = {
  view: true,
  listings: true,
  buyers: true,
  ship: true,
  answer: true,
  refund: true,
  promotions: true,
  money: true,
};
const days = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();

describe('Store health scoring', () => {
  it('costs more the larger the share of listings', () => {
    expect(sharePoints('should', 0, 1000)).toBe(0);
    expect(sharePoints('should', 1, 1000)).toBe(1);
    expect(sharePoints('should', 100, 1000)).toBe(2);
    expect(sharePoints('should', 250, 1000)).toBe(6);
    expect(sharePoints('should', 900, 1000)).toBe(6);
    expect(sharePoints('act_now', 500, 1000)).toBe(12);
  });

  it('names the level', () => {
    expect([100, 85, 84, 65, 64, 0].map(healthLevel)).toEqual([
      'good',
      'good',
      'fair',
      'fair',
      'poor',
      'poor',
    ]);
  });

  it('has a right for every one-click action the API accepts', () => {
    expect(Object.keys(HEALTH_ACTION_NEEDS).sort()).toEqual(
      [...HEALTH_ACTIONS].sort(),
    );
  });
});

describe('StoreHealthService', () => {
  const query = jest.fn();
  const actions = { store: jest.fn(() => Promise.resolve({ storeId: STORE })) };
  const buyers = {
    questions: jest.fn(),
    offers: jest.fn(),
    feedback: jest.fn(),
    awaitingFeedback: jest.fn(),
    leaveFeedback: jest.fn(),
  };
  const marketing = {
    watcherListings: jest.fn(),
    sellingLimit: jest.fn(),
    money: jest.fn(),
    createSale: jest.fn(),
    offerToWatchers: jest.fn(),
  };
  const returns = { list: jest.fn() };
  const live = { request: jest.fn(), refreshStore: jest.fn() };
  let service: StoreHealthService;

  /** What the store's own tables say; each test changes what it needs. */
  let facts: Record<string, unknown>;
  let duplicateRows: unknown[];
  let orderRow: { late: number; today: number };
  let staleRows: Array<{ itemId: string }>;
  let floorRows: unknown[];

  beforeEach(() => {
    jest.clearAllMocks();
    facts = {
      live: 1000,
      stale: 0,
      shortTitles: 0,
      noSku: 0,
      syncedAt: days(-1),
    };
    duplicateRows = [];
    orderRow = { late: 0, today: 0 };
    staleRows = [];
    floorRows = [];
    query.mockReset().mockImplementation((sql: string) => {
      if (sql.includes('"shortTitles"')) return Promise.resolve([facts]);
      if (sql.includes('WITH twice')) return Promise.resolve(duplicateRows);
      if (sql.includes('AS looked'))
        return Promise.resolve([{ looked: 1000, one: 0 }]);
      if (sql.includes('AS late')) return Promise.resolve([orderRow]);
      if (sql.includes('f.floor - l.price')) return Promise.resolve(floorRows);
      if (sql.includes('ORDER BY l.ebay_start_time LIMIT'))
        return Promise.resolve(staleRows);
      return Promise.resolve([]);
    });
    buyers.questions.mockResolvedValue({ items: [], total: 0 });
    buyers.offers.mockResolvedValue({ items: [] });
    buyers.feedback.mockResolvedValue({ items: [] });
    buyers.awaitingFeedback.mockResolvedValue({ items: [] });
    marketing.watcherListings.mockResolvedValue({ items: [], total: 0 });
    marketing.sellingLimit.mockResolvedValue({
      amount: { value: 100000, currency: 'USD' },
      quantity: 10000,
      activeListings: 1000,
      activeValue: 20000,
    });
    marketing.money.mockResolvedValue({
      funds: { available: { value: 120, currency: 'USD' } },
    });
    returns.list.mockResolvedValue({ counts: { needsReply: 0 } });
    service = new StoreHealthService(
      { query } as never,
      actions as never,
      buyers as never,
      marketing as never,
      returns as never,
      live as never,
    );
  });

  const find = async (id: string, may = ALL) =>
    (await service.health(user, ORG, STORE, may, true)).findings.find(
      (f) => f.id === id,
    );

  it('gives a clean store 100 and nothing to do', async () => {
    const health = await service.health(user, ORG, STORE, ALL);
    expect(health).toMatchObject({
      score: 100,
      level: 'good',
      findings: [],
      unchecked: [],
      listings: 1000,
    });
    expect(actions.store).toHaveBeenCalledWith(user, ORG, STORE, 'view');
  });

  it('puts what has a deadline first and takes the points off', async () => {
    orderRow = { late: 2, today: 3 };
    returns.list.mockResolvedValue({ counts: { needsReply: 1 } });
    facts.stale = 250;
    buyers.questions.mockResolvedValue({
      total: 2,
      items: [
        {
          buyer: 'a',
          askedAt: days(-3),
          itemId: '1',
          itemTitle: 'Coat',
          subject: '',
        },
        {
          buyer: 'b',
          askedAt: days(-0.1),
          itemId: null,
          itemTitle: null,
          subject: 'Hi',
        },
      ],
    });
    const health = await service.health(user, ORG, STORE, ALL);
    expect(health.findings.map((f) => [f.id, f.severity, f.points])).toEqual([
      ['returns_waiting', 'act_now', 12],
      ['orders_late', 'act_now', 12],
      ['questions_waiting', 'act_now', 12],
      ['orders_today', 'should', 6],
      ['stale', 'should', 6],
    ]);
    expect(health.score).toBe(52);
    expect(health.level).toBe('poor');
    expect(health.findings[2].title).toBe(
      '2 buyers are waiting for an answer, 1 for more than a day',
    );
    expect(health.findings[1].title).toBe(
      '2 orders are past the date eBay expects them sent',
    );
  });

  it('gives every finding its reason and, where one step fixes it, the step in full', async () => {
    facts.stale = 40;
    const stale = await find('stale');
    expect(stale?.why).toContain('search favours listings that sell');
    expect(stale?.see?.filters).toMatchObject({ hasSales: 'no' });
    expect(stale?.action).toMatchObject({
      id: 'sale_stale',
      label: 'Put 40 on sale: 10% for 14 days',
      allowed: true,
    });
    expect(stale?.action?.confirm).toContain('10% off the 40 listings');
    expect(stale?.action?.confirm).toContain('MergeKart price');
  });

  it('shows the step but does not offer it to someone who may not take it', async () => {
    facts.stale = 40;
    const stale = await find('stale', { ...ALL, promotions: false });
    expect(stale?.action?.allowed).toBe(false);
  });

  it('leaves buyer and money findings out for someone who may not see them', async () => {
    orderRow = { late: 5, today: 0 };
    marketing.money.mockResolvedValue({
      funds: { available: { value: -6232.43, currency: 'USD' } },
    });
    const health = await service.health(
      user,
      ORG,
      STORE,
      { ...ALL, buyers: false, money: false },
      true,
    );
    expect(health.findings).toEqual([]);
    expect(buyers.questions).not.toHaveBeenCalled();
    expect(marketing.money).not.toHaveBeenCalled();
    const full = await service.health(user, ORG, STORE, ALL, true);
    expect(full.findings.map((f) => f.id)).toEqual([
      'orders_late',
      'funds_negative',
    ]);
  });

  it('names a part it could not read and still shows the rest', async () => {
    buyers.offers.mockRejectedValue(new Error('eBay could not be reached'));
    facts.noSku = 10;
    const health = await service.health(user, ORG, STORE, ALL);
    expect(health.unchecked).toEqual(['offers from buyers']);
    expect(health.findings.map((f) => f.id)).toEqual(['no_sku']);
  });

  it('checks suspected duplicates on eBay before any of them can be ended', async () => {
    duplicateRows = [
      {
        sku: 'A-1',
        site: 'EBAY_US',
        items: ['11', '12', '13'],
        title: 'Brake pad',
        checked: false,
      },
      {
        sku: 'B-2',
        site: 'EBAY_US',
        items: ['21', '22'],
        title: 'Mirror',
        checked: false,
      },
    ];
    const found = await find('duplicates');
    expect(found).toMatchObject({
      severity: 'should',
      count: 2,
      title:
        '2 SKUs are live more than once on the same eBay site (3 extra listings); none confirmed on eBay yet',
    });
    expect(found?.action).toMatchObject({
      id: 'check_duplicates',
      label: 'Check 5 on eBay',
    });
    expect(found?.action?.confirm).toContain('Nothing on eBay changes');
    // An old row of the copy must never cost a SKU its only live listing.
    await expect(
      service.apply(user, ORG, STORE, 'end_duplicates'),
    ).rejects.toThrow('No duplicate is confirmed on eBay right now');
    expect(live.request).not.toHaveBeenCalled();
    live.request.mockResolvedValue({ batchId: 'b', queued: 5, skipped: 0 });
    await service.apply(user, ORG, STORE, 'check_duplicates');
    expect(live.request).toHaveBeenCalledWith(user, STORE, {
      organizationId: ORG,
      itemIds: ['11', '12', '13', '21', '22'],
      action: 'refresh',
    });
  });

  it('ends only confirmed duplicates, keeping the listing with the most sales', async () => {
    duplicateRows = [
      {
        sku: 'A-1',
        site: 'EBAY_US',
        items: ['11', '12', '13'],
        title: 'Brake pad',
        checked: true,
      },
      {
        sku: 'B-2',
        site: 'EBAY_US',
        items: ['21', '22'],
        title: 'Mirror',
        checked: true,
      },
    ];
    const found = await find('duplicates');
    expect(found).toMatchObject({
      severity: 'act_now',
      title:
        '2 SKUs are live more than once on the same eBay site (3 extra listings)',
    });
    expect(found?.action?.label).toBe('End 3 extra copies');
    live.request.mockResolvedValue({ batchId: 'b', queued: 3, skipped: 0 });
    await expect(
      service.apply(user, ORG, STORE, 'end_duplicates'),
    ).resolves.toEqual({
      result: '3 listings are being ended on eBay. Follow it under Changes.',
    });
    expect(live.request).toHaveBeenCalledWith(user, STORE, {
      organizationId: ORG,
      itemIds: ['12', '13', '22'],
      action: 'end',
    });
    expect(actions.store).toHaveBeenLastCalledWith(user, ORG, STORE, 'operate');

    // One group confirmed, one not: checking comes first, and ending leaves the unconfirmed one alone.
    duplicateRows = [
      {
        sku: 'A-1',
        site: 'EBAY_US',
        items: ['11', '12'],
        title: 'Brake pad',
        checked: true,
      },
      {
        sku: 'B-2',
        site: 'EBAY_US',
        items: ['21', '22'],
        title: 'Mirror',
        checked: false,
      },
    ];
    const mixed = await find('duplicates');
    expect(mixed?.title).toContain('; 1 confirmed on eBay yet');
    expect(mixed?.action?.id).toBe('check_duplicates');
    live.request.mockClear();
    await service.apply(user, ORG, STORE, 'end_duplicates');
    expect(live.request.mock.calls[0][2].itemIds).toEqual(['12']);
  });

  it('warns when the copy of the listings is old, and can read it again', async () => {
    facts.syncedAt = days(-12);
    const old = await find('old_copy');
    expect(old?.title).toBe('The copy of this store’s listings is 12 days old');
    live.refreshStore.mockResolvedValue({ started: true, calls: 620 });
    const out = await service.apply(user, ORG, STORE, 'read_store');
    expect(out.result).toContain('about 620 calls');
  });

  it('lists fashion listings priced under their MergeKart price', async () => {
    floorRows = [
      { itemId: '61', title: 'Wool coat', price: '41.99', floor: '65', n: 381 },
      {
        itemId: '62',
        title: 'Polo shirt',
        price: '39.89',
        floor: '65',
        n: 381,
      },
    ];
    const found = await find('under_floor');
    expect(found).toMatchObject({
      severity: 'should',
      count: 381,
      title: '381 listings are priced under their MergeKart price',
    });
    expect(found?.examples[0]).toEqual({
      itemId: '61',
      label: 'Wool coat',
      detail: '41.99 now, floor 65.00',
    });
    expect(found?.action).toBeUndefined();
  });

  it('flags the selling limit only when it is nearly reached', async () => {
    await expect(find('limit_near')).resolves.toBeUndefined();
    marketing.sellingLimit.mockResolvedValue({
      amount: { value: 100000, currency: 'USD' },
      quantity: 1000,
      activeListings: 960,
      activeValue: 20000,
    });
    await expect(find('limit_near')).resolves.toMatchObject({
      severity: 'act_now',
      title: 'About 96% of the monthly selling limit is taken by what is live',
    });
  });

  it('works out again what a click acts on, from the store as it is now', async () => {
    staleRows = [{ itemId: '31' }, { itemId: '32' }];
    marketing.createSale.mockResolvedValue({
      result: 'Sale created on eBay (9@EBAY_US): 10% off 2 listings',
      id: '9@EBAY_US',
    });
    await expect(
      service.apply(user, ORG, STORE, 'sale_stale'),
    ).resolves.toEqual({
      result: 'Sale created on eBay (9@EBAY_US): 10% off 2 listings.',
    });
    const sale = marketing.createSale.mock.calls[0][2];
    expect(sale).toMatchObject({ percentOff: 10, itemIds: ['31', '32'] });
    expect(sale.confirmLarge).toBeUndefined();
    expect(new Date(sale.endDate).getTime()).toBeGreaterThan(
      Date.now() + 13 * 86400_000,
    );

    staleRows = [];
    await expect(service.apply(user, ORG, STORE, 'sale_stale')).rejects.toThrow(
      'No listing is waiting that long now.',
    );
  });

  it('leaves feedback for at most 25 buyers a click', async () => {
    buyers.awaitingFeedback.mockResolvedValue({
      items: Array.from({ length: 40 }, (_, i) => ({
        itemId: `4${i}`,
        buyer: `buyer${i}`,
        transactionId: `9${i}`,
        orderLineItemId: null,
      })),
    });
    buyers.leaveFeedback.mockResolvedValue({
      left: 24,
      refused: 1,
      results: [],
    });
    await expect(
      service.apply(user, ORG, STORE, 'leave_feedback'),
    ).resolves.toEqual({
      result: 'Feedback left for 24 buyers, 1 refused by eBay.',
    });
    const dto = buyers.leaveFeedback.mock.calls[0][2];
    expect(dto.sales).toHaveLength(25);
    expect(dto.text).toBe(HEALTH_FEEDBACK_TEXT);
    // Read from eBay again, not from the copy shown on the page.
    expect(buyers.awaitingFeedback).toHaveBeenLastCalledWith(user, STORE, {
      organizationId: ORG,
      refresh: 'yes',
    });
  });

  it('offers to watchers of at most 50 listings a click', async () => {
    marketing.watcherListings.mockResolvedValue({
      total: 70,
      items: Array.from({ length: 70 }, (_, i) => ({
        itemId: `5${i}`,
        title: 'x',
      })),
    });
    const found = await find('watchers');
    expect(found?.action?.label).toBe('Send 10% off to the watchers of 50');
    marketing.offerToWatchers.mockResolvedValue({
      sent: 48,
      refused: 2,
      results: [],
    });
    await expect(
      service.apply(user, ORG, STORE, 'offer_watchers'),
    ).resolves.toEqual({ result: 'Offers sent for 48 listings, 2 not sent.' });
    expect(marketing.offerToWatchers.mock.calls[0][2].itemIds).toHaveLength(50);
  });

  it('shows the same answer for five minutes, and a fresh one after a click', async () => {
    await service.health(user, ORG, STORE, ALL);
    await service.health(user, ORG, STORE, ALL);
    expect(buyers.questions).toHaveBeenCalledTimes(1);
    live.refreshStore.mockResolvedValue({ started: false, calls: 0 });
    await service.apply(user, ORG, STORE, 'read_store');
    await service.health(user, ORG, STORE, ALL);
    expect(buyers.questions).toHaveBeenCalledTimes(2);
  });
});
