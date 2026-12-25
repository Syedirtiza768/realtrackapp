/* eslint-disable @typescript-eslint/require-await -- in-memory Redis and API fakes */
import { randomUUID } from 'node:crypto';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import type { Repository } from 'typeorm';
import type { AuthAuditService } from '../auth/auth-audit.service.js';
import type { User } from '../auth/entities/user.entity.js';
import type { RbacService } from '../rbac/rbac.service.js';
import { McpActionRunner, STORE_DESK_PATH } from './mcp-action-runner.js';
import { McpActionStore } from './mcp-action-store.js';
import type { ActionHost } from './mcp-action-tools.js';
import { validateArgs } from './mcp-args.js';
import type { McpImageStager } from './mcp-image-stager.js';
import type { McpInternalApi } from './mcp-internal-api.js';
import { deskWorkspacesFor, storeDeskTools } from './mcp-store-desk-tools.js';
import type { ToolCallContext } from './mcp-tool-kit.js';
import type { McpConfig } from './mcp.config.js';

class MemoryRedis {
  data = new Map<string, string>();
  lists = new Map<string, string[]>();
  async get(k: string) {
    return this.data.get(k) ?? null;
  }
  async set(k: string, v: string, ...o: unknown[]) {
    if (o.includes('NX') && this.data.has(k)) return null;
    this.data.set(k, v);
    return 'OK';
  }
  async del(k: string) {
    return this.data.delete(k) ? 1 : 0;
  }
  async lrange(k: string, a: number, b: number) {
    return (this.lists.get(k) ?? []).slice(a, b + 1);
  }
  multi() {
    const chain = {
      set: (k: string, v: string) => (this.data.set(k, v), chain),
      lpush: (k: string, v: string) => (
        this.lists.set(k, [v, ...(this.lists.get(k) ?? [])]),
        chain
      ),
      ltrim: () => chain,
      expire: () => chain,
      exec: async () => [],
    };
    return chain;
  }
}

const ORG = randomUUID();
const STORE = randomUUID();
const VIEW_ONLY = randomUUID();
const user = { id: randomUUID(), active: true } as User;
const FASHION = ['fashion.access', 'fashion.stores.view'];
const BASE = `/store-workspace/fashion/${STORE}`;

describe('MCP store workspace tools', () => {
  let store: McpActionStore;
  let host: ActionHost;
  let runner: McpActionRunner;
  let calls: {
    method: string;
    path: string;
    query?: unknown;
    body?: Record<string, unknown>;
  }[];
  let answers: Record<string, unknown>;
  let may: Record<string, boolean>;

  const answer = async (
    method: string,
    path: string,
    more: { query?: unknown; body?: unknown } = {},
  ) => {
    calls.push({
      method,
      path,
      query: more.query,
      body: more.body as Record<string, unknown>,
    });
    const value = answers[`${method} ${path}`];
    if (value === undefined) throw new Error(`unexpected ${method} ${path}`);
    const out: unknown =
      typeof value === 'function'
        ? (value as (b: unknown) => unknown)(more.body)
        : value;
    if (out instanceof Error) throw out;
    return out;
  };
  const ctx = { user, permissions: new Set(FASHION) } as ToolCallContext;
  const run = async (name: string, args: Record<string, unknown>) => {
    const tool = storeDeskTools(host).find((t) => t.name === name)!;
    return (await tool.run(
      validateArgs(tool.schema(ctx.permissions), args),
      ctx,
    )) as Record<string, unknown>;
  };
  const approveAndRun = async (approvalId: unknown) => {
    const approval = await store.getApproval(approvalId as string, user.id);
    const action = await store.createAction(user.id, approval!.plan);
    await runner.run(action.id);
    return (await store.getAction(action.id))!;
  };
  const at = { workspace: 'fashion', storeId: STORE };

  beforeEach(() => {
    calls = [];
    may = {
      view: true,
      listings: true,
      buyers: true,
      answer: true,
      promotions: true,
      money: false,
    };
    const redis = new MemoryRedis();
    store = new McpActionStore(redis as unknown as Redis);
    answers = {
      'GET /store-workspace/fashion/attention': () => ({
        stores: [
          { storeId: STORE, storeName: 'Fashion store', late: 1, dueToday: 0 },
        ],
        disconnected: [],
        may,
      }),
      'GET /store-workspace/fashion/stores': () => ({
        stores: [
          { storeId: STORE, storeName: 'Fashion store', canEdit: true },
          { storeId: VIEW_ONLY, storeName: 'Other', canEdit: false },
        ],
        disconnected: [],
        may,
      }),
    };
    host = {
      get: (_c: unknown, path: string, query?: unknown) =>
        answer('GET', path, { query }),
      post: (_c: unknown, path: string, body: unknown) =>
        answer('POST', path, { body }),
      workspaceFor: async () => ORG,
      store,
      approvalUrl: (id?: string) => `https://x.test/ai-approvals/${id}`,
      assertActionsEnabled: () => undefined,
    } as unknown as ActionHost;
    runner = new McpActionRunner(
      store,
      {
        request: (
          _u: User,
          method: string,
          path: string,
          o: { body?: unknown } = {},
        ) => answer(method, path, { body: o.body }),
      } as unknown as McpInternalApi,
      {
        getPermissionKeysForUser: async () =>
          new Set(['mcp.connect', 'mcp.write']),
      } as unknown as RbacService,
      { actionsEnabled: true } as McpConfig,
      { log: async () => undefined } as unknown as AuthAuditService,
      { findOne: async () => user } as unknown as Repository<User>,
      redis as unknown as Redis,
      {} as Queue,
      {} as McpImageStager,
    );
  });

  it('offers each workspace only to someone who can open its stores', () => {
    expect(deskWorkspacesFor(new Set(FASHION))).toEqual(['fashion']);
    expect(deskWorkspacesFor(new Set(['pim.claim', 'fashion.access']))).toEqual(
      ['auto-parts'],
    );
    expect(deskWorkspacesFor(new Set(['orders.view']))).toEqual([]);
    const tools = storeDeskTools(host);
    expect(tools.every((t) => !t.available(new Set(['orders.view'])))).toBe(
      true,
    );
    expect(tools.every((t) => t.available(new Set(FASHION)))).toBe(true);
    const schema = tools[0].schema(new Set(FASHION));
    expect(schema.properties.workspace.enum).toEqual(['fashion']);
    // Changes are marked as such, so they are listed only on connections allowed to change things.
    expect(
      tools.filter((t) => t.write === 'action').map((t) => t.name),
    ).toEqual([
      'apply_store_health_action',
      'answer_buyer_question',
      'answer_best_offer',
      'reply_to_feedback',
      'create_store_sale',
      'create_store_discount',
      'send_offers_to_watchers',
      'change_live_listings',
    ]);
  });

  it('lists a workspace’s stores with what waits in each', async () => {
    const out = await run('list_store_workspaces', { workspace: 'fashion' });
    expect(calls.at(-1)!.path).toBe('/store-workspace/fashion/attention');
    expect(out.stores).toEqual([
      expect.objectContaining({ storeName: 'Fashion store', late: 1 }),
    ]);
  });

  it('prepares volume pricing from flat steps, and a coupon', async () => {
    const volume = await run('create_store_discount', {
      ...at,
      kind: 'volume',
      name: 'Buy more',
      endDate: '2027-02-01T00:00:00Z',
      itemIds: ['110000000001'],
      percentFor2: 10,
      percentFor3: 15,
    });
    expect(volume.preview).toMatchObject({
      kind: 'Volume pricing',
      steps: '10% off for 2, 15% off for 3',
      listings: 1,
    });
    answers[`POST ${BASE}/promotions/discounts`] = {
      result: 'Volume pricing created on eBay for 1 listing',
    };
    const done = await approveAndRun(volume.approvalId);
    expect(done.status).toBe('done');
    expect(calls.at(-1)!.body).toMatchObject({
      kind: 'volume',
      tiers: [
        { quantity: 2, percentOff: 10 },
        { quantity: 3, percentOff: 15 },
      ],
      itemIds: ['110000000001'],
      confirmLarge: true,
    });
    const coupon = await run('create_store_discount', {
      ...at,
      kind: 'coupon',
      name: 'Extra 5% off',
      endDate: '2027-02-01T00:00:00Z',
      wholeStore: true,
      couponCode: 'WINTER5',
      percentOff: 5,
    });
    expect((coupon.preview as { warnings: string[] }).warnings[0]).toContain(
      'cannot leave out listings it takes under their MergeKart price',
    );
    await expect(
      run('create_store_discount', {
        ...at,
        kind: 'volume',
        name: 'Buy more',
        endDate: '2027-02-01T00:00:00Z',
        itemIds: ['110000000001'],
      }),
    ).rejects.toThrow('Give percentFor2 at least');
  });

  it('refuses a workspace the user cannot open', async () => {
    await expect(
      run('list_store_workspaces', { workspace: 'auto-parts' }),
    ).rejects.toThrow();
  });

  it('reads one part of a store with only the filters that part takes', async () => {
    answers[`GET ${BASE}/questions`] = { items: [], total: 0 };
    await run('read_store_desk', {
      ...at,
      what: 'questions',
      status: 'waiting',
      days: 7,
      refresh: true,
      minPrice: 5,
    });
    expect(calls.at(-1)).toMatchObject({
      path: `${BASE}/questions`,
      query: {
        organizationId: ORG,
        status: 'waiting',
        days: 7,
        refresh: 'yes',
      },
    });
    expect(
      (calls.at(-1)!.query as Record<string, unknown>).minPrice,
    ).toBeUndefined();
  });

  it('prepares an answer to a buyer and sends it only after approval', async () => {
    answers[`POST ${BASE}/questions/answer`] = {
      result: 'Answer sent to the buyer',
    };
    const out = await run('answer_buyer_question', {
      ...at,
      messageId: '6600000000001',
      buyer: 'buyer_one',
      itemId: '110000000001',
      body: 'Yes, 19 inches.',
    });
    expect(out.nothingChangedYet).toBe(true);
    expect(out.preview).toMatchObject({
      store: 'Fashion store',
      to: 'buyer_one',
      answer: 'Yes, 19 inches.',
    });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const done = await approveAndRun(out.approvalId);
    expect(done).toMatchObject({ status: 'done', done: 1, failed: 0 });
    expect(done.notes).toEqual([
      'Answer to buyer_one: Answer sent to the buyer',
    ]);
    expect(calls.at(-1)).toMatchObject({
      method: 'POST',
      path: `${BASE}/questions/answer`,
      body: {
        organizationId: ORG,
        messageId: '6600000000001',
        buyer: 'buyer_one',
        body: 'Yes, 19 inches.',
        showOnListing: false,
      },
    });
  });

  it('does not prepare what the account may not do, or in a view-only store', async () => {
    may.promotions = false;
    await expect(
      run('create_store_sale', {
        ...at,
        name: 'Winter',
        percentOff: 10,
        endDate: '2027-01-05T00:00:00Z',
        itemIds: ['110000000001'],
      }),
    ).rejects.toThrow('not set up to do this in Fashion store');
    await expect(
      run('answer_buyer_question', {
        workspace: 'fashion',
        storeId: VIEW_ONLY,
        messageId: '6600000000001',
        buyer: 'b',
        body: 'Hello',
      }),
    ).rejects.toThrow('view Other but not change');
    await expect(
      run('answer_buyer_question', {
        workspace: 'fashion',
        storeId: randomUUID(),
        messageId: '6600000000001',
        buyer: 'b',
        body: 'Hello',
      }),
    ).rejects.toThrow('No connected store');
  });

  it('accepting an offer needs the right to change listings; declining only to answer', async () => {
    may.listings = false;
    const offer = {
      ...at,
      offerId: '9001',
      itemId: '110000000009',
      offered: 30,
    };
    await expect(
      run('answer_best_offer', { ...offer, action: 'accept' }),
    ).rejects.toThrow('not set up');
    await expect(
      run('answer_best_offer', { ...offer, action: 'counter', price: 25 }),
    ).rejects.toThrow('above what the buyer offered');
    const out = await run('answer_best_offer', { ...offer, action: 'decline' });
    expect(out.nothingChangedYet).toBe(true);
  });

  it('says on the approval page when a sale is large or covers the whole store', async () => {
    const out = await run('create_store_sale', {
      ...at,
      name: 'Clearance',
      percentOff: 40,
      endDate: '2027-01-05T00:00:00Z',
      wholeStore: true,
    });
    const warnings = (out.preview as { warnings: string[] }).warnings;
    expect(warnings).toEqual([
      '40% is a large discount.',
      'Every listing of the store is reduced, also ones added during the sale.',
      'This is sent to eBay as soon as you approve it.',
    ]);
    await expect(
      run('create_store_sale', {
        ...at,
        name: 'Clearance',
        percentOff: 10,
        endDate: '2027-01-05T00:00:00Z',
      }),
    ).rejects.toThrow('Give itemIds, or wholeStore=true');
  });

  it('applies a health recommendation only while the store still has that finding', async () => {
    answers[`GET ${BASE}/health`] = {
      findings: [
        {
          title: '3 SKUs are live more than once',
          why: 'Duplicate listings policy.',
          action: {
            id: 'end_duplicates',
            label: 'End 4 extra copies',
            confirm: 'Ends 4 listings on eBay.',
          },
        },
      ],
    };
    await expect(
      run('apply_store_health_action', { ...at, action: 'sale_stale' }),
    ).rejects.toThrow('no finding with this action');
    const out = await run('apply_store_health_action', {
      ...at,
      action: 'end_duplicates',
    });
    expect(out.preview).toMatchObject({
      finding: '3 SKUs are live more than once',
      whatHappens: 'Ends 4 listings on eBay.',
    });
    answers[`POST ${BASE}/health/apply`] = {
      result: '4 listings are being ended on eBay.',
    };
    const done = await approveAndRun(out.approvalId);
    expect(done.status).toBe('done');
    expect(calls.at(-1)!.body).toEqual({
      action: 'end_duplicates',
      organizationId: ORG,
    });
  });

  it('reports what eBay or the API refused as a failed step', async () => {
    answers[`POST ${BASE}/live/changes`] = new Error(
      'Changing 2 listings needs about 6 eBay calls and too few are left today.',
    );
    const out = await run('change_live_listings', {
      ...at,
      itemIds: ['110000000001', '110000000002'],
      action: 'price',
      mode: 'percent',
      value: -10,
    });
    const done = await approveAndRun(out.approvalId);
    expect(done).toMatchObject({ status: 'failed', done: 0, failed: 1 });
    expect(done.errors[0].message).toContain('too few are left today');
    await expect(
      run('change_live_listings', {
        ...at,
        itemIds: ['110000000001'],
        action: 'price',
        value: 5,
      }),
    ).rejects.toThrow('Give the mode');
  });

  it('never sends a step twice after an interruption', async () => {
    answers[`POST ${BASE}/feedback/reply`] = {
      result: 'Reply posted under the feedback',
    };
    const out = await run('reply_to_feedback', {
      ...at,
      feedbackId: '3000000000010',
      buyer: 'buyer_four',
      text: 'Thank you!',
    });
    const approval = await store.getApproval(out.approvalId as string, user.id);
    const action = await store.createAction(user.id, approval!.plan);
    // The process stopped after the step was marked as started.
    const record = (await store.getAction(action.id))!;
    record.params.started = 1;
    await store.saveAction(record);
    await runner.run(action.id);
    const done = (await store.getAction(action.id))!;
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(done.failed).toBe(1);
    expect(done.errors[0].message).toContain(
      'Check on eBay whether it went through',
    );
  });

  it('lets a plan call only a store’s own workspace routes', () => {
    expect(STORE_DESK_PATH.test(`${BASE}/questions/answer`)).toBe(true);
    expect(
      STORE_DESK_PATH.test(`/store-workspace/auto-parts/${STORE}/health/apply`),
    ).toBe(true);
    expect(
      STORE_DESK_PATH.test(`/store-workspace/fashion/${STORE}/../../users`),
    ).toBe(false);
    expect(STORE_DESK_PATH.test(`/users/${STORE}/delete`)).toBe(false);
    expect(
      STORE_DESK_PATH.test(`/store-workspace/other/${STORE}/live/changes`),
    ).toBe(false);
    expect(STORE_DESK_PATH.test(`${BASE}/live/changes?x=1`)).toBe(false);
  });
});
