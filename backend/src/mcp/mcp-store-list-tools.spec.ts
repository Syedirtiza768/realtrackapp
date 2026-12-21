/* eslint-disable @typescript-eslint/require-await -- in-memory Redis and API fakes */
import { randomUUID } from 'node:crypto';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import type { Repository } from 'typeorm';
import type { AuthAuditService } from '../auth/auth-audit.service.js';
import type { User } from '../auth/entities/user.entity.js';
import type { RbacService } from '../rbac/rbac.service.js';
import { McpActionRunner } from './mcp-action-runner.js';
import { McpActionStore, type ActionPlan } from './mcp-action-store.js';
import type { ActionHost } from './mcp-action-tools.js';
import type { McpImageStager } from './mcp-image-stager.js';
import { InternalApiError, type McpInternalApi } from './mcp-internal-api.js';
import { validateArgs } from './mcp-args.js';
import { importRows, storeListTools } from './mcp-store-list-tools.js';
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
const EXPIRED = randomUUID();
const user = { id: randomUUID(), active: true } as User;
const ids = (n: number) => Array.from({ length: n }, () => randomUUID());

describe('MCP store list tools', () => {
  let redis: MemoryRedis;
  let store: McpActionStore;
  let host: ActionHost;
  let runner: McpActionRunner;
  let calls: { method: string; path: string; body?: Record<string, unknown> }[];
  /** Answers by "METHOD path-without-store"; a function gets the body. */
  let answers: Record<string, unknown>;

  const answer = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body: body as Record<string, unknown> });
    const key = `${method} ${path.replace(`/store-lists/${STORE}`, '')}`;
    const value = answers[key];
    if (value === undefined) throw new Error(`unexpected ${key}`);
    const out: unknown =
      typeof value === 'function'
        ? (value as (b: unknown) => unknown)(body)
        : value;
    if (out instanceof Error) throw out;
    return out;
  };
  const ctx = {
    user,
    permissions: new Set(['pim.claim', 'catalog.view', 'ebay.publish']),
  } as ToolCallContext;
  const run = async (name: string, args: Record<string, unknown>) => {
    const tool = storeListTools(host).find((t) => t.name === name)!;
    return (await tool.run(
      validateArgs(tool.schema(ctx.permissions), args),
      ctx,
    )) as Record<string, unknown>;
  };
  /** Approves on the user's behalf and runs the plan. */
  const approveAndRun = async (approvalId: unknown) => {
    const approval = await store.getApproval(approvalId as string, user.id);
    const action = await store.createAction(user.id, approval!.plan);
    await runner.run(action.id);
    return (await store.getAction(action.id))!;
  };

  beforeEach(() => {
    calls = [];
    redis = new MemoryRedis();
    store = new McpActionStore(redis as unknown as Redis);
    answers = {
      'GET /store-lists/stores': {
        stores: [
          {
            storeId: STORE,
            storeName: 'Salvage',
            marketplaceId: 'EBAY_MOTORS_US',
            canEdit: true,
          },
          { storeId: VIEW_ONLY, storeName: 'Other', canEdit: false },
        ],
        disconnected: [{ storeId: EXPIRED, storeName: 'Old' }],
      },
    };
    host = {
      get: (_c: unknown, path: string) => answer('GET', path),
      post: (_c: unknown, path: string, body: unknown) =>
        answer('POST', path, body),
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
        ) => answer(method, path, o.body),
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

  it('offers reading with pim.claim and changes only with their own permissions', () => {
    const names = (...p: string[]) =>
      storeListTools(host)
        .filter((t) => t.available(new Set(p)))
        .map((t) => t.name);
    expect(names('catalog.view', 'ebay.publish')).toEqual([]);
    expect(names('pim.claim')).toEqual([
      'list_store_lists',
      'search_store_list',
      'get_store_parts',
    ]);
    expect(names('pim.claim', 'ebay.publish')).toEqual(
      expect.arrayContaining(['propose_store_content', 'publish_store_parts']),
    );
    // Reading works on every connection; the rest needs "allow changes".
    const tools = storeListTools(host);
    expect(tools.slice(0, 3).every((t) => !t.write)).toBe(true);
    expect(tools.slice(3).every((t) => t.write === 'action')).toBe(true);
  });

  it('refuses stores the user cannot change', async () => {
    const [id] = ids(1);
    for (const [storeId, message] of [
      [VIEW_ONLY, 'can only view Other'],
      [EXPIRED, 'login has expired'],
      [randomUUID(), 'no access'],
    ])
      for (const tool of ['add_to_store_list', 'publish_store_parts'])
        await expect(
          run(tool, { storeId, catalogProductIds: [id] }),
        ).rejects.toThrow(message);
    expect(calls.every((c) => c.path === '/store-lists/stores')).toBe(true);
  });

  it('returns whole parts and names the ones that did not fit', async () => {
    const [a, b, c] = ids(3);
    const row = (catalogProductId: string) => ({
      catalogProductId,
      description: 'x'.repeat(30_000),
      version: 'v',
    });
    answers['POST /export'] = { rows: [row(a), row(b)], specificsWaiting: 0 };
    const out = await run('get_store_parts', {
      storeId: STORE,
      catalogProductIds: [a, b, c],
    });
    expect(out.parts).toEqual([row(a)]);
    expect(out.askAgainFor).toEqual([b]);
    expect(out.notInList).toContain('1 of these parts');
  });

  it('adds only parts that can be sold and are not in the list yet', async () => {
    const [fresh, listed, blocked, missing] = ids(4);
    const part = (id: string, more = {}) => ({
      catalogProductId: id,
      sku: id.slice(0, 4),
      title: 'Part',
      quantity: 1,
      blocked: null,
      stores: [],
      ...more,
    });
    answers['GET /store-lists/products'] = {
      items: [
        part(fresh, {
          stores: [{ storeId: VIEW_ONLY, storeName: 'Other', live: true }],
        }),
        part(listed, { stores: [{ storeId: STORE, storeName: 'Salvage' }] }),
        part(blocked, { blocked: 'No stock' }),
      ],
    };
    const out = await run('add_to_store_list', {
      storeId: STORE,
      catalogProductIds: [fresh, listed, blocked, missing],
    });
    expect(out).toMatchObject({
      nothingChangedYet: true,
      alreadyInList: 1,
      notFound: 1,
      cannotBeSoldCount: 1,
      preview: { storeParts: [{ note: 'also in Other' }] },
    });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    answers['POST /items'] = {
      added: 0,
      alreadyInList: 0,
      samePart: [{ sku: 'S2', sameAs: 'S1' }],
      blocked: [],
    };
    const action = await approveAndRun(out.approvalId);
    expect(calls.at(-1)).toMatchObject({
      path: `/store-lists/${STORE}/items`,
      body: { organizationId: ORG, catalogProductIds: [fresh] },
    });
    expect(action).toMatchObject({ done: 0, failed: 1, status: 'failed' });
    expect(action.errors[0].message).toContain('same part as S1');
  });

  describe('content', () => {
    const importId = randomUUID();
    const counts = (more: object) => ({
      total: 1,
      ok: 0,
      conflict: 0,
      lowPrice: 0,
      lowConflict: 0,
      unchanged: 0,
      refused: 0,
      ...more,
    });
    const checked = (status: string, more: object = {}) => ({
      sku: 'A',
      status,
      lowPrice: false,
      messages: [],
      changes: { title: {} },
      ...more,
    });
    const propose = (more: object = {}) =>
      run('propose_store_content', {
        storeId: STORE,
        items: [{ sku: 'A', version: 'v1', title: 'New title' }],
        ...more,
      });

    it('checks, stages, grows and saves one proposal', async () => {
      answers['POST /imports'] = { id: importId, counts: counts({ ok: 1 }) };
      answers[`GET /imports/${importId}`] = {
        total: 1,
        rows: [checked('ok')],
      };
      const first = await propose({ description: 'better titles' });
      expect(first.results).toMatchObject([
        { sku: 'A', result: 'will be saved', fields: ['title'] },
      ]);
      expect(first.preview).toMatchObject({
        storeImport: { organizationId: ORG, storeId: STORE, importId },
      });

      const opened = (await store.getApproval(
        first.approvalId as string,
        user.id,
      ))!.expiresAt;
      await new Promise((r) => setTimeout(r, 5));
      answers['POST /imports'] = {
        id: importId,
        counts: counts({ total: 2, ok: 2 }),
      };
      const second = await propose({
        appendTo: first.approvalId,
        items: [{ sku: 'B', price: 12.5 }],
      });
      expect(second).toMatchObject({
        approvalId: first.approvalId,
        partsToSave: 2,
      });
      expect(
        calls.filter((c) => c.path.endsWith('/imports')).at(-1)!.body,
      ).toMatchObject({
        importId,
        rows: [{ row: 2, sku: 'B', price: '12.5' }],
      });
      // The user looked at the first version only, so approving is refused.
      await expect(
        store.decideApproval(
          first.approvalId as string,
          user.id,
          'approved',
          async () => 'x',
          opened,
        ),
      ).rejects.toThrow('added more');

      answers[`POST /imports/${importId}/apply`] = {
        status: 'applied',
        counts: { applied: 1 },
      };
      const action = await approveAndRun(first.approvalId);
      expect(calls.at(-1)!.body).toEqual({
        organizationId: ORG,
        confirmLow: false,
      });
      expect(action).toMatchObject({ status: 'done', done: 1, failed: 1 });
    });

    it('counts an import that a restarted run had already saved', async () => {
      answers['POST /imports'] = { id: importId, counts: counts({ ok: 1 }) };
      answers[`GET /imports/${importId}`] = {
        total: 1,
        rows: [checked('ok')],
        import: { status: 'applied', counts: { applied: 1 } },
      };
      answers[`POST /imports/${importId}/apply`] = new InternalApiError(
        409,
        'already saved',
      );
      const { approvalId } = await propose();
      expect(await approveAndRun(approvalId)).toMatchObject({
        status: 'done',
        done: 1,
      });
      answers[`GET /imports/${importId}`] = { import: { status: 'undone' } };
      expect((await approveAndRun(approvalId)).status).toBe('failed');
    });

    it('leaves out low prices unless the user asked for them', async () => {
      answers['POST /imports'] = {
        id: importId,
        counts: counts({ ok: 1, lowPrice: 1 }),
      };
      answers[`GET /imports/${importId}`] = {
        total: 1,
        rows: [checked('ok', { lowPrice: true })],
      };
      await expect(propose()).rejects.toThrow(/None .* low price/);
      const out = await propose({ allowLowPrices: true });
      const plan = (await store.getApproval(out.approvalId as string, user.id))!
        .plan;
      expect(plan.params.allowLowPrices).toBe(true);
      expect(JSON.stringify(plan.summary.warnings)).toContain('30% under');
    });

    it('will not add to another store’s or a decided proposal', async () => {
      const plan = {
        kind: 'store_content',
        params: { storeId: randomUUID(), importId },
        summary: {},
      } as unknown as ActionPlan;
      const other = await store.createApproval(user.id, plan);
      await expect(propose({ appendTo: other.id })).rejects.toThrow(
        'same store',
      );
      plan.params.storeId = STORE;
      const decided = await store.createApproval(user.id, plan);
      await store.decideApproval(decided.id, user.id, 'rejected');
      await expect(propose({ appendTo: decided.id })).rejects.toThrow(
        'same store',
      );
    });

    it('turns the assistant’s values into import rows', () => {
      expect(
        importRows(
          [
            {
              sku: ' A ',
              price: 9.5,
              specifics: { Color: ['Black', 'Red'], Note: 'a | b\nMPN: 1' },
              vehicles: [{ year: 2010, make: 'BMW', model: '325i', trim: '' }],
            },
            { sku: 'B', usePimVehicles: true, title: 'CLEAR' },
          ],
          3,
        ),
      ).toEqual([
        {
          row: 3,
          sku: 'A',
          price: '9.5',
          specifics: 'Color: Black\nColor: Red\nNote: a, b, MPN: 1',
          vehicles: [{ year: '2010', make: 'BMW', model: '325i' }],
        },
        { row: 4, sku: 'B', title: 'CLEAR', clearVehicles: true },
      ]);
      for (const [item, message] of [
        [{ title: 'x' }, 'sku is required'],
        [{ sku: 'A', version: 'v' }, 'proposes nothing'],
        [{ sku: 'A', brand: 'BMW' }, 'unknown key(s) brand'],
        [{ sku: 'A', vehicles: [{ make: 'BMW' }] }, 'needs year'],
        [{ sku: 'A', title: { a: 1 } }, 'title must be text'],
      ] as const)
        expect(() => importRows([{ ...item }], 1)).toThrow(message);
      expect(() =>
        importRows(
          [
            { sku: 'A', title: 'x' },
            { sku: 'A', title: 'y' },
          ],
          1,
        ),
      ).toThrow('twice');
    });
  });

  describe('publishing', () => {
    const row = (catalogProductId: string, more: object = {}) => ({
      catalogProductId,
      sku: catalogProductId.slice(0, 6),
      title: 'Part',
      price: 10,
      quantity: 1,
      live: false,
      ...more,
    });

    it('stages only ready parts and publishes them in small steps', async () => {
      const all = ids(60);
      const [held, live, sold] = all;
      answers['POST /check'] = (b: { catalogProductIds: string[] }) => ({
        held: b.catalogProductIds.includes(held)
          ? [{ catalogProductId: held, sku: 'H', reasons: ['No photo'] }]
          : [],
      });
      answers['POST /export'] = {
        rows: all.map((id) =>
          row(id, {
            ...(id === live ? { live: true } : {}),
            ...(id === sold ? { quantity: 0 } : {}),
          }),
        ),
      };
      const out = await run('publish_store_parts', {
        storeId: STORE,
        catalogProductIds: all,
      });
      expect(out).toMatchObject({
        leftOut: [{ sku: 'H', reasons: ['No photo'] }],
        alreadyLive: [live.slice(0, 6)],
        soldOut: [sold.slice(0, 6)],
        notInList: 0,
      });
      expect(out.preview).toMatchObject({ moreParts: 37, currency: 'USD' });
      expect(calls.filter((c) => c.path.endsWith('/check'))).toHaveLength(3);
      expect(calls.some((c) => c.path.endsWith('/publish'))).toBe(false);

      let n = 0;
      answers['POST /publish'] = (b: { catalogProductIds: string[] }) => {
        n += 1;
        if (n === 2) return new InternalApiError(502, 'timed out');
        return {
          queued: b.catalogProductIds.length - 1,
          jobId: `j${n}`,
          held: [{ sku: 'X', reasons: ['Sold meanwhile'] }],
          alreadyLive: 0,
          publishing: 0,
        };
      };
      const action = await approveAndRun(out.approvalId);
      const sent = calls
        .filter((c) => c.path.endsWith('/publish'))
        .map((c) => c.body!.catalogProductIds as string[]);
      expect(sent.map((s) => s.length)).toEqual([25, 25, 7]);
      expect(sent.flat()).toEqual(all.slice(3));
      expect(action).toMatchObject({
        status: 'done',
        total: 57,
        done: 24 + 6,
        failed: 1 + 25 + 1,
        jobIds: ['automotive:j1', 'automotive:j3'],
      });
      expect(JSON.stringify(action.errors)).toContain('may still have been');
    }, 20_000);

    it('stops at a refusal and stages nothing when no part is ready', async () => {
      const all = ids(30);
      answers['POST /check'] = { held: [] };
      answers['POST /export'] = { rows: all.map((id) => row(id)) };
      const out = await run('publish_store_parts', {
        storeId: STORE,
        catalogProductIds: all,
      });
      answers['POST /publish'] = new InternalApiError(400, 'login has expired');
      const action = await approveAndRun(out.approvalId);
      expect(calls.filter((c) => c.path.endsWith('/publish'))).toHaveLength(1);
      expect(action.status).toBe('failed');

      answers['POST /export'] = { rows: [] };
      await expect(
        run('publish_store_parts', {
          storeId: STORE,
          catalogProductIds: all.slice(0, 1),
        }),
      ).rejects.toThrow('None of these parts');
    });
  });
});
