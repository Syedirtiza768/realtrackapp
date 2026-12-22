import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DelayedError } from 'bullmq';
import { DataSource } from 'typeorm';
import { Store } from '../../channels/entities/store.entity.js';
import { ConnectedEbayAccount } from '../../integrations/ebay/entities/connected-ebay-account.entity.js';
import { EbayListingChannel } from '../../integrations/ebay/entities/ebay-listing-channel.entity.js';
import { EbayPublishedListingSyncLog } from '../entities/ebay-published-listing-sync-log.entity.js';
import { EbayPublishedListing } from '../entities/ebay-published-listing.entity.js';
import { PublishedListingsSyncProcessor } from '../processors/published-listings-sync.processor.js';
import { PublishedListingsHealthService } from './published-listings-health.service.js';
import { PublishedListingsStoreReadService } from './published-listings-store-read.service.js';
import {
  PublishedListingsSyncService,
  type PublishedListingsSyncJobPayload,
} from './published-listings-sync.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Reading a whole store from eBay, with PostgreSQL', () => {
  const MP = 'EBAY_AU';
  const RESET = new Date('2030-01-01T08:00:00Z');
  let db: DataSource;
  let sync: PublishedListingsSyncService;
  let worker: PublishedListingsSyncProcessor;
  const org = randomUUID();
  const user = randomUUID();
  const conn = randomUUID();
  const store = randomUUID();
  const account = randomUUID();
  const getSellerList = jest.fn();
  const findLiveItemIdsBySku = jest.fn();
  const getPublishCapacity = jest.fn();
  const enrichListing = jest.fn().mockResolvedValue({
    imageUrls: [],
    compatibility: null,
    description: null,
    title: null,
    listingUrl: null,
    itemSpecifics: {},
    sources: [],
  });
  const queue = { add: jest.fn(), getJobs: jest.fn() };

  const item = (n: number, extra: object = {}) => ({
    itemId: String(700_000 + n),
    sku: `R-${n}`,
    title: `Part ${n}`,
    price: 10 + n,
    currency: 'AUD',
    quantityAvailable: 1,
    quantitySold: 0,
    listingStatus: 'Active',
    listingFormat: 'fixed_price',
    condition: 'Used',
    categoryId: '33563',
    imageUrl: `https://i.ebayimg.com/${n}.jpg`,
    imageUrls: [],
    listingUrl: null,
    startTime: '2026-12-01T00:00:00.000Z',
    endTime: '2027-01-01T00:00:00.000Z',
    ...extra,
  });
  const page = (items: object[], hasMore = false) => ({
    items,
    hasMore,
    page: 1,
    totalPages: 1,
  });
  const known = (
    n: number,
    marketplace = MP,
    extra: { status?: string; offer?: string } = {},
  ) =>
    db.query(
      `INSERT INTO ebay_published_listings
         (organization_id, store_id, ebay_account_id, marketplace_id, ebay_item_id, sku, title, currency, listing_status, offer_id, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Old', 'AUD', $7, $8, now() - interval '20 days')`,
      [
        org,
        store,
        account,
        marketplace,
        String(700_000 + n),
        `R-${n}`,
        extra.status ?? 'active',
        extra.offer ?? null,
      ],
    );
  const rows = async () =>
    (
      await db.query<Array<{ i: string; m: string; s: string }>>(
        `SELECT ebay_item_id::int - 700000 AS i, marketplace_id AS m, listing_status AS s FROM ebay_published_listings WHERE ebay_account_id = $1 ORDER BY 1, 2`,
        [account],
      )
    ).map((r) => `${r.i} ${r.m} ${r.s}`);

  /** A queue job whose data survives, as in Redis. */
  async function newJob() {
    const log = await db.getRepository(EbayPublishedListingSyncLog).save({
      organizationId: org,
      ebayAccountId: account,
      trigger: 'scheduled',
      status: 'pending',
    } as Partial<EbayPublishedListingSyncLog>);
    const job = {
      id: 'j',
      data: {
        organizationId: org,
        ebayAccountId: account,
        syncLogId: log.id,
        syncMode: 'full',
      } as PublishedListingsSyncJobPayload,
      updateData: jest.fn((data: PublishedListingsSyncJobPayload) => {
        job.data = JSON.parse(
          JSON.stringify(data),
        ) as PublishedListingsSyncJobPayload;
        return Promise.resolve();
      }),
      moveToDelayed: jest.fn().mockResolvedValue(undefined),
    };
    return { job, logId: log.id };
  }
  const run = (job: object) => worker.process(job as never, 'token');
  const logRow = async (id: string) =>
    (
      await db.query<Array<Record<string, unknown>>>(
        `SELECT status, items_processed AS n, warnings, errors FROM ebay_published_listing_sync_logs WHERE id = $1`,
        [id],
      )
    )[0];

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'SR', $1::uuid::text)`,
      [org],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name) VALUES ($1::uuid, $1::uuid::text || '@example.test', 'x', 'U')`,
      [user],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'x')`,
      [conn, user],
    );
    await db.query(
      `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id)
       VALUES ($1, $2, $3, 'ebay', 'AU', 'active', '${MP}')`,
      [store, org, conn],
    );
    await db.query(
      `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
       VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, 'AU', 'active')`,
      [account, org, conn, store],
    );
    const trading = { getSellerList, findLiveItemIdsBySku } as never;
    const health = new PublishedListingsHealthService();
    const read = new PublishedListingsStoreReadService(
      db.getRepository(EbayPublishedListing),
      trading,
      { getPublishCapacity } as never,
      health,
    );
    read.sleep = () => Promise.resolve();
    sync = new PublishedListingsSyncService(
      db.getRepository(ConnectedEbayAccount),
      db.getRepository(EbayPublishedListing),
      db.getRepository(EbayPublishedListingSyncLog),
      db.getRepository(EbayListingChannel),
      db.getRepository(Store),
      null as never,
      trading,
      null as never,
      health,
      { enrichListing } as never,
      queue as never,
      read,
    );
    worker = new PublishedListingsSyncProcessor(sync);
  }, 60_000);

  beforeEach(async () => {
    jest.clearAllMocks();
    getSellerList.mockReset();
    await db.query(
      `DELETE FROM ebay_published_listings WHERE ebay_account_id = $1`,
      [account],
    );
    await db.query(
      `DELETE FROM ebay_published_listing_sync_logs WHERE ebay_account_id = $1`,
      [account],
    );
    await db.query(
      `UPDATE connected_ebay_accounts SET last_successful_sync_at = NULL WHERE id = $1`,
      [account],
    );
    queue.getJobs.mockResolvedValue([]);
    getPublishCapacity.mockResolvedValue({
      remaining: 4000,
      limit: 5000,
      reset: RESET,
    });
    // By default eBay knows none of the listings asked about.
    findLiveItemIdsBySku.mockImplementation(
      (_s: string, items: Array<{ itemId: string }>) =>
        Promise.resolve({
          live: new Set(),
          checked: new Set(items.map((i) => i.itemId)),
          calls: 1,
        }),
    );
  });

  afterAll(async () => {
    await db?.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db?.destroy();
  });

  it("saves each listing's own eBay site, and keeps it when eBay leaves it out", async () => {
    getSellerList.mockResolvedValueOnce(
      page([
        item(1, { site: 'eBayMotors' }),
        item(2, { site: 'Germany' }),
        item(3),
      ]),
    );
    await run((await newJob()).job);
    getSellerList.mockResolvedValueOnce(page([item(1), item(2), item(3)]));
    await run((await newJob()).job);
    const saved = await db.query<Array<{ s: string | null }>>(
      `SELECT listing_site AS s FROM ebay_published_listings WHERE ebay_account_id = $1 ORDER BY ebay_item_id`,
      [account],
    );
    expect(saved.map((r) => r.s)).toEqual(['US', 'DE', null]);
  });

  it('saves page by page, ends what eBay no longer has, and marks the store as read', async () => {
    await known(1, MP, { offer: 'O1' });
    await known(9);
    getSellerList
      .mockResolvedValueOnce(page([item(1), item(2)], true))
      .mockResolvedValueOnce(page([item(3, { quantityAvailable: 0 })]));
    const { job, logId } = await newJob();
    await run(job);
    expect(await rows()).toEqual([
      `1 ${MP} active`,
      `2 ${MP} active`,
      `3 ${MP} out_of_stock`,
      `9 ${MP} ended`,
    ]);
    expect(await logRow(logId)).toMatchObject({ status: 'completed', n: 3 });
    const [row] = await db.query<Array<Record<string, unknown>>>(
      `SELECT l.title, l.offer_id AS offer, a.last_successful_sync_at IS NOT NULL AS read
         FROM ebay_published_listings l JOIN connected_ebay_accounts a ON a.id = l.ebay_account_id WHERE l.ebay_item_id = '700001'`,
    );
    expect(row).toEqual({ title: 'Part 1', offer: 'O1', read: true });
  });

  it('goes on from the next page after a restart, and still counts earlier pages as seen', async () => {
    getSellerList
      .mockResolvedValueOnce(page([item(1)], true))
      .mockResolvedValueOnce(page([item(2)], true));
    const { job, logId } = await newJob();
    // The backend dies while saving its place after page 2.
    const keep = job.updateData.getMockImplementation()!;
    job.updateData
      .mockImplementationOnce(keep)
      .mockImplementationOnce(async (d) => {
        await keep(d);
        throw new Error('process killed');
      });
    await expect(run(job)).rejects.toThrow('process killed');

    getSellerList.mockResolvedValueOnce(page([item(3)]));
    await run(job);
    const calls = getSellerList.mock.calls as Array<
      [string, { page: number; window: { from: Date } }]
    >;
    expect(calls.map((c) => c[1].page)).toEqual([1, 2, 3]);
    // One window for the whole read, or later pages would shift.
    expect(new Set(calls.map((c) => c[1].window.from.getTime())).size).toBe(1);
    expect(await rows()).toEqual([1, 2, 3].map((n) => `${n} ${MP} active`));
    expect(await logRow(logId)).toMatchObject({ status: 'completed', n: 3 });
  });

  it('waits for the daily allowance without losing its place or ending anything', async () => {
    await known(9);
    getSellerList.mockResolvedValueOnce(page([item(1)], true));
    getPublishCapacity
      .mockResolvedValueOnce({ remaining: 4000, limit: 5000, reset: RESET })
      .mockResolvedValueOnce({ remaining: 1500, limit: 5000, reset: RESET });
    const { job, logId } = await newJob();
    await expect(run(job)).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledWith(
      RESET.getTime() + 120_000,
      'token',
    );
    expect(job.data.progress).toMatchObject({ page: 2, pagesDone: false });
    expect(await rows()).toEqual([`1 ${MP} active`, `9 ${MP} active`]);
    const log = await logRow(logId);
    expect(log.status).toBe('running');
    expect(JSON.stringify(log.warnings)).toMatch(/daily call allowance/);

    getSellerList.mockResolvedValueOnce(page([item(2)]));
    await run(job);
    expect(await rows()).toEqual([
      `1 ${MP} active`,
      `2 ${MP} active`,
      `9 ${MP} ended`,
    ]);
  });

  it('tries a failed page again, then pauses instead of giving up the store', async () => {
    getSellerList
      .mockRejectedValueOnce(new Error('Internal error'))
      .mockResolvedValueOnce(page([item(1)], true))
      .mockRejectedValue(new Error('Internal error'));
    const { job } = await newJob();
    await expect(run(job)).rejects.toBeInstanceOf(DelayedError);
    expect(getSellerList).toHaveBeenCalledTimes(5);
    expect(job.data.progress).toMatchObject({ page: 2, pauses: 1 });
  });

  it('keeps an unseen listing that eBay still has, and leaves unchecked ones alone', async () => {
    await known(8);
    await known(9);
    getSellerList.mockResolvedValueOnce(page([item(1)]));
    findLiveItemIdsBySku.mockResolvedValue({
      live: new Set(['700008']),
      checked: new Set(['700008']),
      calls: 1,
    });
    await run((await newJob()).job);
    expect(await rows()).toEqual([1, 8, 9].map((n) => `${n} ${MP} active`));
  });

  it('never ends a store because eBay returned an empty list', async () => {
    for (let n = 1; n <= 101; n++) await known(n);
    getSellerList.mockResolvedValue(page([]));
    const { job, logId } = await newJob();
    await run(job);
    expect((await rows()).every((r) => r.endsWith('active'))).toBe(true);
    expect((await logRow(logId)).status).toBe('failed');
  });

  it('retires old copies from before the marketplace was corrected', async () => {
    await known(1, 'EBAY_MOTORS_US', { offer: 'OLD-OFFER' }); // also found now
    await known(2, 'EBAY_MOTORS_US'); // still live, missed by the read
    await known(3, 'EBAY_MOTORS_US'); // gone
    await known(3, 'EBAY_US');
    await known(4, 'EBAY_MOTORS_US', { status: 'ended' }); // history stays
    getSellerList.mockResolvedValueOnce(page([item(1)]));
    findLiveItemIdsBySku.mockImplementation(
      (_s: string, items: Array<{ itemId: string }>) =>
        Promise.resolve({
          live: new Set(['700002']),
          checked: new Set(items.map((i) => i.itemId)),
          calls: 1,
        }),
    );
    await run((await newJob()).job);
    expect(await rows()).toEqual([
      `1 ${MP} active`,
      '1 EBAY_MOTORS_US superseded',
      `2 ${MP} active`,
      `3 ${MP} ended`,
      expect.stringMatching(/^3 EBAY_(MOTORS_)?US active$/),
      '4 EBAY_MOTORS_US ended',
    ]);
    const [kept] = await db.query<Array<{ offer: string }>>(
      `SELECT offer_id AS offer FROM ebay_published_listings WHERE ebay_item_id = '700001' AND marketplace_id = $1`,
      [MP],
    );
    expect(kept.offer).toBe('OLD-OFFER');
    // The second old copy of item 3 now has a twin, so the next read retires it.
    getSellerList.mockResolvedValueOnce(page([item(1), item(2)]));
    await run((await newJob()).job);
    expect((await rows()).filter((r) => r.startsWith('3 '))).toEqual([
      `3 ${MP} ended`,
      expect.stringMatching(/^3 EBAY_(MOTORS_)?US superseded$/),
    ]);
  });

  it('closes logs that a restart left open, and does not queue a store twice', async () => {
    const old = await newJob();
    await db.query(
      `UPDATE ebay_published_listing_sync_logs SET status = 'running', started_at = now() - interval '7 days' WHERE id = $1`,
      [old.logId],
    );
    getSellerList.mockResolvedValue(page([item(1)]));
    await run((await newJob()).job);
    expect((await logRow(old.logId)).status).toBe('failed');

    queue.getJobs.mockResolvedValue([{ data: { ebayAccountId: account } }]);
    const again = await sync.enqueueSync({
      organizationId: org,
      ebayAccountId: account,
    });
    expect(again.jobIds).toEqual([]);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('does not repeat a finished read when restarted while adding details', async () => {
    getSellerList.mockResolvedValue(page([item(1)]));
    const { job } = await newJob();
    await run(job);
    await run(job);
    expect(getSellerList).toHaveBeenCalledTimes(1);
  });

  it('uses only the calls that are left for the check of unseen listings', async () => {
    for (let n = 2; n <= 120; n++) await known(n);
    getSellerList.mockResolvedValueOnce(page([item(1)]));
    getPublishCapacity.mockResolvedValue({
      remaining: 1501,
      limit: 5000,
      reset: RESET,
    });
    await run((await newJob()).job);
    expect(
      (findLiveItemIdsBySku.mock.calls as Array<[string, unknown[]]>)[0][1],
    ).toHaveLength(50);
    const states = await rows();
    expect(states.filter((r) => r.endsWith('ended'))).toHaveLength(50);
  });
});
