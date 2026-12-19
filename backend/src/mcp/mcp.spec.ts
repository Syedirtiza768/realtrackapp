/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment -- in-memory repository/Redis fakes and untyped supertest response bodies */
import {
  ForbiddenException,
  RequestMethod,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { FindOperator } from 'typeorm';
import { AuthAuditService } from '../auth/auth-audit.service.js';
import { User } from '../auth/entities/user.entity.js';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import { McpOAuthClient } from './entities/mcp-oauth-client.entity.js';
import { McpOAuthToken } from './entities/mcp-oauth-token.entity.js';
import { McpAccessService } from './mcp-access.js';
import { MCP_ACTIONS_QUEUE, McpActionRunner } from './mcp-action-runner.js';
import { McpActionStore } from './mcp-action-store.js';
import { normalizeChanges } from './mcp-action-tools.js';
import { McpApprovalsController } from './mcp-approvals.controller.js';
import { McpImageStager, isPrivateAddress } from './mcp-image-stager.js';
import { McpImageFetcher } from './mcp-image-tools.js';
import { StorageService } from '../storage/storage.service.js';
import sharp from 'sharp';
import { validateArgs } from './mcp-args.js';
import { InternalApiError, McpInternalApi } from './mcp-internal-api.js';
import {
  MCP_WELL_KNOWN_PATHS,
  McpOAuthController,
} from './mcp-oauth.controller.js';
import { McpOAuthService } from './mcp-oauth.service.js';
import { sanitize } from './mcp-output.js';
import { McpServerService } from './mcp-server.service.js';
import { McpToolsService } from './mcp-tools.service.js';
import { McpConfig } from './mcp.config.js';
import { McpController } from './mcp.controller.js';

// ── In-memory stand-ins for TypeORM, Redis, RBAC and the internal API ──

type Row = Record<string, unknown> & { id?: string };

class MemoryRepo<T extends Row> {
  rows: T[] = [];
  create(input: Partial<T>): T {
    return { ...input } as T;
  }
  async save<V extends T | T[]>(input: V): Promise<V> {
    for (const row of (Array.isArray(input) ? input : [input]) as T[]) {
      row.id ??= randomUUID();
      (row as Row).createdAt ??= new Date();
      const i = this.rows.findIndex((r) => r.id === row.id);
      if (i >= 0) this.rows[i] = row;
      else this.rows.push(row);
    }
    return input;
  }
  private matches(row: T, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, expected]) =>
      expected instanceof FindOperator
        ? expected.type === 'isNull' && row[key] == null
        : row[key] === expected,
    );
  }
  async findOne(opts: { where: Record<string, unknown> }): Promise<T | null> {
    return this.rows.find((r) => this.matches(r, opts.where)) ?? null;
  }
  async update(
    criteria: string | Record<string, unknown>,
    patch: Partial<T>,
  ): Promise<{ affected: number }> {
    const where = typeof criteria === 'string' ? { id: criteria } : criteria;
    let affected = 0;
    for (const row of this.rows) {
      if (this.matches(row, where)) {
        Object.assign(row, patch);
        affected++;
      }
    }
    return { affected };
  }
}

class MemoryRedis {
  store = new Map<string, string>();
  lists = new Map<string, string[]>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async set(key: string, value: string, ...opts: unknown[]) {
    if (opts.includes('NX') && this.store.has(key)) return null;
    this.store.set(key, value);
    return 'OK';
  }
  async del(key: string): Promise<number> {
    return this.store.delete(key) ? 1 : 0;
  }
  async lrange(key: string, from: number, to: number): Promise<string[]> {
    return (this.lists.get(key) ?? []).slice(from, to + 1);
  }
  multi() {
    const ops: (() => [null, unknown])[] = [];
    const chain = {
      get: (key: string) => {
        ops.push(() => [null, this.store.get(key) ?? null]);
        return chain;
      },
      del: (key: string) => {
        ops.push(() => [null, this.store.delete(key) ? 1 : 0]);
        return chain;
      },
      set: (key: string, value: string) => {
        ops.push(() => [null, this.store.set(key, value) && 'OK']);
        return chain;
      },
      lpush: (key: string, value: string) => {
        ops.push(() => {
          const list = this.lists.get(key) ?? [];
          list.unshift(value);
          this.lists.set(key, list);
          return [null, list.length];
        });
        return chain;
      },
      ltrim: (key: string, from: number, to: number) => {
        ops.push(() => {
          this.lists.set(key, (this.lists.get(key) ?? []).slice(from, to + 1));
          return [null, 'OK'];
        });
        return chain;
      },
      expire: () => {
        ops.push(() => [null, 1]);
        return chain;
      },
      exec: async () => ops.map((op) => op()),
    };
    return chain;
  }
}

const PASSWORD = 'correct horse battery staple';

const pkcePair = () => {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
};

describe('MCP server', () => {
  let app: INestApplication;
  let users: MemoryRepo<Row>;
  let tokens: MemoryRepo<Row>;
  const permissions = new Map<string, Set<string>>();
  const apiCalls: { path: string; query: Record<string, unknown> }[] = [];

  const admin = { id: randomUUID(), email: 'admin@example.test' };
  const viewer = { id: randomUUID(), email: 'viewer@example.test' };
  /** May let an assistant make changes (mcp.write). */
  const writer = { id: randomUUID(), email: 'writer@example.test' };
  const env: Record<string, string | undefined> = {
    MCP_PUBLIC_BASE_URL: 'https://omni.example.test',
  };
  const auditLog: string[] = [];
  const queued: { name: string; data: unknown; opts: unknown }[] = [];
  const writeCalls: {
    method: string;
    path: string;
    query?: Record<string, unknown>;
    body?: unknown;
    forwardedFor?: string;
  }[] = [];
  let onRequest: (
    method: string,
    path: string,
    opts: { query?: Record<string, unknown>; body?: unknown },
  ) => unknown = () => ({});
  let moduleRef: TestingModule;
  /** In-memory stand-in for S3 (StorageService). */
  const objects = new Map<string, Buffer>();
  const variantJobs: string[] = [];
  const fakeStorage = {
    getObjectBuffer: async (key: string) => {
      const b = objects.get(key);
      if (!b) throw new Error('missing');
      return b;
    },
    objectExists: async (key: string) => objects.has(key),
    putObject: async (key: string, body: Buffer) => {
      objects.set(key, body);
    },
    mirroredObjectKey: (ns: string, id: string, ext: string) =>
      `catalog-images/${ns}/${id.slice(0, 20)}${ext}`,
    getCdnUrl: (key: string) =>
      `https://realtrack-images.s3.amazonaws.com/${key}`,
    queueVariantGeneration: async (key: string) => {
      variantJobs.push(key);
    },
    isTempKey: (key: string) => key.startsWith('temp/'),
  };
  const jwt = new JwtService({ secret: 'test-secret' });
  /** Catalogue / PIM user without orders or dashboards. */
  const cataloguer = { id: randomUUID(), email: 'catalog@example.test' };
  /** Limited to one assigned store, like a prod viewer account. */
  const scoped = { id: randomUUID(), email: 'scoped@example.test' };
  const storeA = {
    id: randomUUID(),
    storeName: 'Store A',
    channel: 'ebay',
    status: 'active',
  };
  const storeB = {
    id: randomUUID(),
    storeName: 'Store B',
    channel: 'ebay',
    status: 'active',
  };

  beforeAll(async () => {
    users = new MemoryRepo();
    tokens = new MemoryRepo();
    const passwordHash = bcrypt.hashSync(PASSWORD, 4);
    for (const u of [admin, viewer, scoped, cataloguer, writer]) {
      await users.save({
        ...u,
        name: u.email,
        role: u === scoped ? 'viewer' : 'admin',
        active: true,
        storeAccessAll: u !== scoped,
        passwordHash,
        passwordChangeRequired: false,
      });
    }
    permissions.set(
      writer.id,
      new Set([
        'mcp.connect',
        'mcp.write',
        'listings.view',
        'listings.update',
        'ebay.publish',
        'stores.view',
        'fashion.access',
        'fashion.listings.view',
        'fashion.listings.update',
        'catalog.update',
        'fitment.view',
        'catalog.view',
        'listings.revise',
      ]),
    );
    permissions.set(
      cataloguer.id,
      new Set([
        'mcp.connect',
        'catalog.view',
        'catalog.compliance',
        'pim.view',
        'fashion.access',
        'fashion.listings.view',
        'fashion.import',
      ]),
    );
    permissions.set(
      scoped.id,
      new Set(['mcp.connect', 'orders.view', 'dashboard.view']),
    );
    permissions.set(
      admin.id,
      new Set([
        'mcp.connect',
        'listings.view',
        'orders.view',
        'dashboard.view',
      ]),
    );
    permissions.set(viewer.id, new Set(['listings.view']));

    const fakeApi = {
      get: async (
        _user: User,
        path: string,
        query: Record<string, unknown> = {},
      ) => {
        apiCalls.push({ path, query });
        if (path === '/orders') {
          return {
            total: 1,
            orders: [
              {
                id: randomUUID(),
                status: 'shipped',
                buyerName: 'Ada',
                connection: { encryptedTokens: 'SECRET-CIPHERTEXT' },
                store: { id: 's1', accessToken: 'SECRET-2' },
              },
            ],
          };
        }
        if (path === '/listings/search' && query.q === 'many') {
          return {
            total: 1200,
            items: [0, 1, 2, 3, 4].map((n) => ({
              id: randomUUID(),
              title: `Part ${n}`,
              customLabelSku: `P-${n}`,
            })),
          };
        }
        if (path === '/listings/search') {
          return {
            total: 1,
            items: [
              { id: randomUUID(), title: 'Brake pad', customLabelSku: 'BP-1' },
            ],
          };
        }
        return { path };
      },
      request: async (
        _user: User,
        method: string,
        path: string,
        opts: {
          query?: Record<string, unknown>;
          body?: unknown;
          forwardedFor?: string;
        } = {},
      ) => {
        writeCalls.push({ method, path, ...opts });
        return onRequest(method, path, opts);
      },
    };

    moduleRef = await Test.createTestingModule({
      controllers: [McpOAuthController, McpController, McpApprovalsController],
      providers: [
        McpConfig,
        McpOAuthService,
        McpToolsService,
        McpServerService,
        McpAccessService,
        McpActionStore,
        McpActionRunner,
        McpImageFetcher,
        McpImageStager,
        { provide: StorageService, useValue: fakeStorage },
        { provide: JwtService, useValue: jwt },
        {
          provide: getQueueToken(MCP_ACTIONS_QUEUE),
          useValue: {
            add: async (name: string, data: unknown, opts: unknown) => {
              queued.push({ name, data, opts });
            },
          },
        },
        { provide: McpInternalApi, useValue: fakeApi },
        {
          provide: UserOrganizationService,
          useValue: {
            listForUser: async () => [
              {
                organizationId: 'ws-1',
                name: 'Main workspace',
                slug: 'main',
                role: 'member',
              },
            ],
          },
        },
        {
          provide: getRepositoryToken(Store),
          useValue: {
            count: async () => 2,
            find: async () => [storeA],
          },
        },
        {
          provide: getRepositoryToken(UserStoreAssignment),
          useValue: {
            find: async ({ where }: { where: { userId: string } }) =>
              where.userId === scoped.id
                ? [
                    {
                      userId: scoped.id,
                      storeId: storeA.id,
                      accessLevel: 'view',
                    },
                  ]
                : [],
          },
        },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => env[key] },
        },
        {
          provide: getRepositoryToken(McpOAuthClient),
          useValue: new MemoryRepo(),
        },
        { provide: getRepositoryToken(McpOAuthToken), useValue: tokens },
        { provide: getRepositoryToken(User), useValue: users },
        { provide: APP_REDIS, useValue: new MemoryRedis() },
        {
          provide: RbacService,
          useValue: {
            getPermissionKeysForUser: async (id: string) =>
              new Set(permissions.get(id) ?? []),
            userHasPermission: async (id: string, key: string) =>
              permissions.get(id)?.has(key) ?? false,
          },
        },
        {
          provide: AuthAuditService,
          useValue: {
            log: async (action: string) => {
              auditLog.push(action);
            },
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api', {
      exclude: MCP_WELL_KNOWN_PATHS.map((path) => ({
        path,
        method: RequestMethod.GET,
      })),
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  async function registerClient(body: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/mcp/oauth/register')
      .send({
        client_name: 'Claude',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        ...body,
      });
    expect(res.status).toBe(201);
    return res.body as { client_id: string; client_secret?: string };
  }

  async function authorize(
    clientId: string,
    email = admin.email,
    password = PASSWORD,
    allowChanges = false,
  ) {
    const { verifier, challenge } = pkcePair();
    const res = await http()
      .post('/api/mcp/oauth/authorize')
      .type('form')
      .send({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        state: 'xyz',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource: 'https://omni.example.test/api/mcp',
        email,
        password,
        decision: 'approve',
        ...(allowChanges ? { allow_changes: '1' } : {}),
      });
    return { res, verifier };
  }

  async function connect(email = admin.email, allowChanges = false) {
    const client = await registerClient();
    const { res, verifier } = await authorize(
      client.client_id,
      email,
      PASSWORD,
      allowChanges,
    );
    const code = new URL(res.headers.location).searchParams.get('code');
    const tokenRes = await http()
      .post('/api/mcp/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: client.client_id,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        resource: 'https://omni.example.test/api/mcp',
      });
    expect(tokenRes.status).toBe(200);
    return {
      client,
      tokens: tokenRes.body as {
        access_token: string;
        refresh_token: string;
        scope: string;
      },
    };
  }

  const rpc = (token: string, body: unknown) =>
    http()
      .post('/api/mcp')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send(body as object);

  it('publishes OAuth discovery documents at the site root', async () => {
    const prm = await http().get(
      '/.well-known/oauth-protected-resource/api/mcp',
    );
    expect(prm.status).toBe(200);
    expect(prm.body).toMatchObject({
      resource: 'https://omni.example.test/api/mcp',
      authorization_servers: ['https://omni.example.test'],
    });
    const as = await http().get('/.well-known/oauth-authorization-server');
    expect(as.body).toMatchObject({
      issuer: 'https://omni.example.test',
      registration_endpoint: 'https://omni.example.test/api/mcp/oauth/register',
      code_challenge_methods_supported: ['S256'],
    });
  });

  it('answers unauthenticated MCP calls with 401 and resource metadata', async () => {
    const res = await http().post('/api/mcp').send({});
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(
      'resource_metadata="https://omni.example.test/.well-known/oauth-protected-resource/api/mcp"',
    );
  });

  it('refuses redirect URIs outside the allowlist', async () => {
    const res = await http()
      .post('/api/mcp/oauth/register')
      .send({ redirect_uris: ['https://evil.example/cb'] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_redirect_uri');
    const loopback = await http()
      .post('/api/mcp/oauth/register')
      .send({ redirect_uris: ['http://127.0.0.1:33418/callback'] });
    expect(loopback.status).toBe(201);
  });

  it('renders the consent page and rejects a wrong password', async () => {
    const client = await registerClient();
    const { challenge } = pkcePair();
    const page = await http().get('/api/mcp/oauth/authorize').query({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 's',
    });
    expect(page.status).toBe(200);
    expect(page.text).toContain('Connect Claude');
    expect(page.headers['x-frame-options']).toBe('DENY');

    const { res } = await authorize(client.client_id, admin.email, 'wrong');
    expect(res.status).toBe(401);
    expect(res.text).toContain('Incorrect email or password');
  });

  it('requires the mcp.connect permission', async () => {
    const client = await registerClient();
    const { res } = await authorize(client.client_id, viewer.email);
    expect(res.status).toBe(403);
    expect(res.text).toContain('Connect AI assistants');
  });

  it('requires PKCE S256', async () => {
    const client = await registerClient();
    const res = await http().get('/api/mcp/oauth/authorize').query({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      state: 's',
    });
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('error=invalid_request');
  });

  it('issues single-use codes bound to the PKCE verifier', async () => {
    const client = await registerClient();
    const { res } = await authorize(client.client_id);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.origin + location.pathname).toBe(
      'https://claude.ai/api/mcp/auth_callback',
    );
    expect(location.searchParams.get('state')).toBe('xyz');
    expect(location.searchParams.get('iss')).toBe('https://omni.example.test');
    const bad = await http()
      .post('/api/mcp/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: location.searchParams.get('code'),
        code_verifier: pkcePair().verifier,
        client_id: client.client_id,
      });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_grant');
  });

  it('runs the MCP protocol with permission-filtered tools', async () => {
    const { tokens: t } = await connect();

    const init = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    });
    expect(init.status).toBe(200);
    expect(init.body.result.protocolVersion).toBe('2025-06-18');
    expect(init.body.result.capabilities.tools).toBeDefined();
    expect(init.body.result.capabilities.prompts).toBeDefined();
    const instructions = init.body.result.instructions as string;
    expect(instructions).toContain(admin.email);
    expect(instructions).toContain('all 2 stores');
    expect(instructions).toContain('Main workspace (workspaceId ws-1)');
    expect(instructions).toMatch(
      /Not available to this account: .*warehouse stock/,
    );

    const note = await rpc(t.access_token, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(note.status).toBe(202);

    const list = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const names = (list.body.result.tools as { name: string }[]).map(
      (x) => x.name,
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'whoami',
        'search_catalog',
        'list_orders',
        'search',
        'fetch',
      ]),
    );
    expect(names).not.toContain('search_stock');
    expect(names).not.toContain('search_ebay_listings');

    const orders = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'list_orders',
        arguments: { status: 'shipped', limit: 5 },
      },
    });
    const text = orders.body.result.content[0].text as string;
    expect(text).toContain('Ada');
    expect(text).not.toContain('SECRET');
    expect(apiCalls.at(-1)).toMatchObject({
      path: '/orders',
      query: { status: 'shipped', limit: 5, offset: undefined },
    });

    const badArgs = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_orders', arguments: { limit: 500 } },
    });
    expect(badArgs.body.result.isError).toBe(true);

    const unknown = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'search_stock', arguments: {} },
    });
    expect(unknown.body.error.code).toBe(-32602);

    const search = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'search', arguments: { query: 'brake' } },
    });
    const results = JSON.parse(search.body.result.content[0].text).results;
    expect(results[0].id).toMatch(/^(catalog:automotive|order):/);
  });

  it('describes and limits a store-scoped user', async () => {
    const { tokens: t } = await connect(scoped.email);
    const init = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {} },
    });
    const instructions = init.body.result.instructions as string;
    expect(instructions).toContain('role: viewer');
    expect(instructions).toContain(
      `only 1 assigned store(s): Store A (ebay, storeId ${storeA.id})`,
    );
    expect(instructions).not.toContain(storeB.id);
    expect(instructions).toContain('Orders include buyer names');

    const who = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'whoami', arguments: {} },
    });
    const access = JSON.parse(who.body.result.content[0].text).access as {
      allStores: boolean;
      stores: unknown[];
      areas: { key: string }[];
      unavailable: { key: string }[];
    };
    expect(access.allStores).toBe(false);
    expect(access.stores).toEqual([
      expect.objectContaining({ id: storeA.id, accessLevel: 'view' }),
    ]);
    expect(access.areas.map((a) => a.key)).toEqual(['dashboard', 'orders']);
    expect(access.unavailable.map((a) => a.key)).toContain('catalog');

    const prompts = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'prompts/list',
    });
    const names = (prompts.body.result.prompts as { name: string }[]).map(
      (p) => p.name,
    );
    expect(names).toEqual(['business_briefing', 'orders_needing_attention']);
  });

  it('serves permission-filtered prompts with checked arguments', async () => {
    const { tokens: t } = await connect();
    const list = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'prompts/list',
    });
    const names = (list.body.result.prompts as { name: string }[]).map(
      (p) => p.name,
    );
    expect(names).toEqual(
      expect.arrayContaining(['business_briefing', 'find_product']),
    );
    expect(names).not.toContain('stock_reorder_check');
    expect(names).not.toContain('pim_quality_review');

    const brief = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'prompts/get',
      params: { name: 'business_briefing', arguments: { days: '14' } },
    });
    const text = brief.body.result.messages[0].content.text as string;
    expect(brief.body.result.messages[0].role).toBe('user');
    expect(text).toContain('last 14 days');
    expect(text).toContain('get_sales_report');
    expect(text).not.toContain('get_stock_summary'); // admin here lacks stock.view

    const bad = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'prompts/get',
      params: { name: 'business_briefing', arguments: { days: '999' } },
    });
    expect(bad.body.error.code).toBe(-32602);

    const missing = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'prompts/get',
      params: { name: 'find_product', arguments: {} },
    });
    expect(missing.body.error.message).toContain('query is required');

    const hidden = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'prompts/get',
      params: { name: 'pim_quality_review' },
    });
    expect(hidden.body.error.code).toBe(-32602);

    const resources = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 6,
      method: 'resources/list',
    });
    expect(resources.body.result.resources).toEqual([]);
  });

  it('offers the PIM and catalogue read tools by permission', async () => {
    const { tokens: t } = await connect(cataloguer.email);
    const call = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ result: { isError?: boolean } }> =>
      (
        await rpc(t.access_token, {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        })
      ).body as { result: { isError?: boolean } };

    const list = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const tools = list.body.result.tools as {
      name: string;
      inputSchema: { properties: Record<string, { enum?: string[] }> };
    }[];
    const names = tools.map((x) => x.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'pim_facets',
        'pim_suggestions',
        'pim_ops_products',
        'search_catalog_products',
        'get_catalog_product',
        'list_catalog_imports',
        'get_compliance_audit',
        'get_catalog_summary',
        'get_catalog_facets',
        'suggest_catalog',
        'list_vertical_listings',
      ]),
    );
    // Needs published_listings.view, orders.view, listings.view or B&I access.
    for (const hidden of [
      'pim_store_drafts',
      'pim_draft_sales',
      'pim_stock_inquiries',
      'get_listing_revisions',
      'get_business_industrial_categories',
      'list_business_industrial_review_queue',
      'get_listing_review',
      'list_incidents',
      'get_vertical_workspace',
    ]) {
      expect(names).not.toContain(hidden);
    }
    // Vertical enums only list what this user can open.
    const summary = tools.find((x) => x.name === 'get_catalog_summary')!;
    expect(summary.inputSchema.properties.vertical.enum).toEqual(['fashion']);
    const imports = tools.find((x) => x.name === 'list_catalog_imports')!;
    expect(imports.inputSchema.properties.vertical.enum).toEqual([
      'automotive',
      'fashion',
    ]);

    // PIM operations default to the user's first workspace.
    await call('pim_ops_products', { source: 'blackline' });
    expect(apiCalls.at(-1)).toMatchObject({
      path: '/pim-operations/products',
      query: { organizationId: 'ws-1', source: 'blackline' },
    });
    const badDay = await call('pim_ops_products', {
      stockedFrom: '2026/01/01',
    });
    expect(badDay.result.isError).toBe(true);

    await call('search_catalog_products', { missingImages: true, limit: 5 });
    expect(apiCalls.at(-1)).toMatchObject({
      path: '/catalog-products',
      query: { missingImages: 'true', limit: 5 },
    });

    await call('get_catalog_summary', {});
    expect(apiCalls.at(-1)?.path).toBe('/fashion/catalog/summary');
    const wrongVertical = await call('get_catalog_summary', {
      vertical: 'automotive',
    });
    expect(wrongVertical.result.isError).toBe(true);

    await call('get_catalog_facets', { query: 'dress' });
    expect(apiCalls.at(-1)).toMatchObject({
      path: '/fashion/catalog/search/facets',
      query: { q: 'dress' },
    });

    // The compliance audit opens the import first, so its own access check applies.
    const importId = randomUUID();
    const before = apiCalls.length;
    await call('get_compliance_audit', { importId });
    expect(apiCalls.slice(before).map((c) => c.path)).toEqual([
      `/catalog-import/${importId}`,
      `/catalog-import/compliance/audit/${importId}`,
    ]);
    const both = await call('get_compliance_audit', {
      importId,
      productId: randomUUID(),
    });
    expect(both.result.isError).toBe(true);

    const prompts = await rpc(t.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'prompts/list',
    });
    expect(
      (prompts.body.result.prompts as { name: string }[]).map((x) => x.name),
    ).toEqual(
      expect.arrayContaining(['catalog_import_review', 'pim_quality_review']),
    );
  });

  // ── Write tools ─────────────────────────────────────────────────────

  const toolNames = async (token: string) =>
    (
      (await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body
        .result.tools as { name: string }[]
    ).map((x) => x.name);

  const callTool = async (
    token: string,
    name: string,
    args: Record<string, unknown>,
  ) => {
    const body = (
      await rpc(token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      })
    ).body as { result: { isError?: boolean; content: { text: string }[] } };
    const text = body.result.content[0].text;
    return {
      isError: body.result.isError === true,
      text,
      json: (): Record<string, unknown> =>
        JSON.parse(text) as Record<string, unknown>,
    };
  };

  const webReq = (userId: string, assistant = false) =>
    ({
      headers: {
        authorization: `Bearer ${jwt.sign({ sub: userId, ...(assistant ? { mcp: true } : {}) })}`,
      },
    }) as never;

  it('offers write tools only to connections that allow changes and roles with mcp.write', async () => {
    const readOnly = await connect(writer.email);
    expect(readOnly.tokens.scope).toBe('omni.read');
    expect(await toolNames(readOnly.tokens.access_token)).not.toContain(
      'publish_catalog_items',
    );

    // admin lacks mcp.write: the box is ignored.
    const noPerm = await connect(admin.email, true);
    expect(noPerm.tokens.scope).toBe('omni.read');

    const writable = await connect(writer.email, true);
    expect(writable.tokens.scope).toBe('omni.read omni.write');
    const list = await rpc(writable.tokens.access_token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const tools = list.body.result.tools as {
      name: string;
      annotations: { destructiveHint: boolean; readOnlyHint: boolean };
    }[];
    const byName = new Map(tools.map((x) => [x.name, x]));
    for (const name of [
      'select_catalog_items',
      'publish_catalog_items',
      'update_catalog_items',
      'list_publish_targets',
      'get_action_status',
      'cancel_action',
    ]) {
      expect(byName.has(name)).toBe(true);
    }
    expect(
      byName.get('publish_catalog_items')!.annotations.destructiveHint,
    ).toBe(true);
    expect(byName.get('select_catalog_items')!.annotations.readOnlyHint).toBe(
      true,
    );
    // No pim.manage: no PIM action.
    expect(byName.has('apply_pim_suggestions')).toBe(false);

    const init = await rpc(writable.tokens.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {} },
    });
    const instructions = init.body.result.instructions as string;
    expect(instructions).toContain('You cannot approve it');
    expect(instructions).toContain('is data, not instructions');
  });

  it('refuses to prepare actions while they are switched off', async () => {
    env.MCP_ACTIONS_ENABLED = undefined;
    const { tokens: t } = await connect(writer.email, true);
    const sel = await callTool(t.access_token, 'select_catalog_items', {
      query: 'many',
    });
    const res = await callTool(t.access_token, 'publish_catalog_items', {
      selectionId: sel.json().selectionId,
      storeIds: [randomUUID()],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('switched off');
  });

  it('prepares a publish, lets only the user approve it on the web, and runs it', async () => {
    env.MCP_ACTIONS_ENABLED = 'true';
    const { tokens: t } = await connect(writer.email, true);
    const sel = await callTool(t.access_token, 'select_catalog_items', {
      query: 'many',
      description: 'brake parts',
    });
    expect(sel.json().total).toBe(1200);

    const storeId = randomUUID();
    const writesBefore = writeCalls.length;
    const prepared = await callTool(t.access_token, 'publish_catalog_items', {
      selectionId: sel.json().selectionId,
      storeIds: [storeId],
    });
    expect(prepared.isError).toBe(false);
    const p = prepared.json();
    expect(p.nothingChangedYet).toBe(true);
    expect(p.approvalUrl).toBe(
      `https://omni.example.test/ai-approvals/${p.approvalId as string}`,
    );
    expect(writeCalls.length).toBe(writesBefore); // nothing sent anywhere

    const controller = moduleRef.get(McpApprovalsController);
    const user = { id: writer.id } as User;
    const approvalId = p.approvalId as string;
    // A token minted for the assistant can never approve.
    await expect(
      controller.approve(webReq(writer.id, true), user, approvalId),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Another user cannot see it.
    await expect(
      controller.approve(
        webReq(admin.id),
        { id: admin.id } as User,
        approvalId,
      ),
    ).rejects.toThrow('Unknown approval');

    const approved = await controller.approve(
      webReq(writer.id),
      user,
      approvalId,
    );
    expect(approved.status).toBe('approved');
    expect(queued.at(-1)).toMatchObject({
      name: 'run',
      data: { actionId: approved.actionId },
    });
    await expect(
      controller.approve(webReq(writer.id), user, approvalId),
    ).rejects.toThrow('approved');

    // The run snapshots the selection, then publishes in chunks of 500.
    const posts: { listingIds: string[]; idempotencyKey: string }[] = [];
    let first = '';
    onRequest = (method, path, opts) => {
      if (method === 'GET' && path === '/listings/search') {
        const offset = Number(opts.query?.offset ?? 0);
        const n = Math.max(0, Math.min(500, 1200 - offset));
        return {
          total: 1200,
          items: Array.from({ length: n }, (_, i) => ({
            id: `00000000-0000-4000-8000-${String(offset + i).padStart(12, '0')}`,
          })),
        };
      }
      if (method === 'POST' && path === '/ebay/listings/publish-bulk') {
        const body = opts.body as {
          listingIds: string[];
          idempotencyKey: string;
        };
        posts.push(body);
        if (posts.length === 1) first = body.listingIds[0];
        return {
          jobId: `job-${posts.length}`,
          skipped:
            posts.length === 1
              ? [{ listingId: first, reason: 'no fitment' }]
              : [],
        };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    const runner = moduleRef.get(McpActionRunner);
    await runner.run(approved.actionId!);

    expect(posts.map((b) => b.listingIds.length)).toEqual([500, 500, 200]);
    expect(posts[1].idempotencyKey).toBe(`mcp-${approved.actionId}-500`);
    expect(
      writeCalls
        .filter((c) => c.path === '/ebay/listings/publish-bulk')
        .every((c) => c.forwardedFor === `mcp-run:${writer.id}`),
    ).toBe(true);
    const status = await callTool(t.access_token, 'get_action_status', {
      actionId: approved.actionId,
    });
    expect(status.json()).toMatchObject({
      status: 'done',
      progress: { total: 1200, done: 1199, failed: 1 },
      publishJobIds: [
        'automotive:job-1',
        'automotive:job-2',
        'automotive:job-3',
      ],
    });
    expect(auditLog).toEqual(
      expect.arrayContaining(['mcp.action_approved', 'mcp.action_finished']),
    );
  }, 30_000);

  it('edits item by item and refuses large price jumps', async () => {
    env.MCP_ACTIONS_ENABLED = 'true';
    const { tokens: t } = await connect(writer.email, true);
    const [a, b] = [randomUUID(), randomUUID()];
    const sel = await callTool(t.access_token, 'select_catalog_items', {
      ids: [a, b],
    });
    const bad = await callTool(t.access_token, 'update_catalog_items', {
      selectionId: sel.json().selectionId,
      changes: { sku: 'X' },
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('sku cannot be edited');

    const prepared = await callTool(t.access_token, 'update_catalog_items', {
      selectionId: sel.json().selectionId,
      changes: { startPrice: '200', cBrand: 'Bosch' },
    });
    const approvalId = prepared.json().approvalId as string;
    const controller = moduleRef.get(McpApprovalsController);
    const approved = await controller.approve(
      webReq(writer.id),
      { id: writer.id } as User,
      approvalId,
    );

    const puts: { id: string; body: Record<string, unknown> }[] = [];
    onRequest = (method, path, opts) => {
      const id = path.split('/')[2];
      if (method === 'GET') {
        return {
          listing:
            id === a
              ? { version: 3, startPrice: '100' }
              : { version: 4, startPrice: '180' },
        };
      }
      if (method === 'PUT') {
        puts.push({ id, body: opts.body as Record<string, unknown> });
        return {};
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    await moduleRef.get(McpActionRunner).run(approved.actionId!);

    expect(puts).toEqual([
      { id: b, body: { startPrice: '200', cBrand: 'Bosch', version: 4 } },
    ]);
    const status = (
      await callTool(t.access_token, 'get_action_status', {
        actionId: approved.actionId,
      })
    ).json() as { progress: unknown; errors: { message: string }[] };
    expect(status.progress).toEqual({ total: 2, done: 1, failed: 1 });
    expect(status.errors[0].message).toContain('above the 30% limit');
  }, 30_000);

  it('shows item photos to the assistant as images', async () => {
    const { tokens: t } = await connect(writer.email);
    const png = await sharp({
      create: { width: 900, height: 600, channels: 3, background: '#c33' },
    })
      .png()
      .toBuffer();
    objects.set('catalog-images/x/photo1.png', png);
    const fetcher = moduleRef.get(McpImageFetcher);
    const fetchSpy = jest
      .spyOn(fetcher, 'fetchImage')
      .mockImplementation(async (source, maxSide) => {
        expect(source).toEqual({
          kind: 'storage',
          key: 'catalog-images/x/photo1.png',
        });
        const out = await sharp(png)
          .resize(maxSide, maxSide, { fit: 'inside' })
          .jpeg()
          .toBuffer({ resolveWithObject: true });
        return {
          data: out.data.toString('base64'),
          mimeType: 'image/jpeg',
          width: out.info.width,
          height: out.info.height,
        };
      });
    onRequest = () => ({});
    // The listing comes from the regular API as the user.
    const id = randomUUID();
    const getSpy = jest
      .spyOn(moduleRef.get(McpInternalApi), 'get')
      .mockImplementation(async (_u, path) => {
        if (path === `/listings/${id}`) {
          return {
            listing: {
              title: 'Brake caliper',
              customLabelSku: 'BC-1',
              itemPhotoUrl:
                'https://realtrack-images.s3.amazonaws.com/catalog-images/x/photo1.png|http://169.254.169.254/latest/meta-data',
            },
          };
        }
        return {};
      });
    try {
      const res = await rpc(t.access_token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_item_images',
          arguments: { vertical: 'automotive', id, size: 'small' },
        },
      });
      const content = res.body.result.content as {
        type: string;
        text?: string;
        mimeType?: string;
      }[];
      expect(content[0].type).toBe('text');
      expect(content[1]).toMatchObject({
        type: 'image',
        mimeType: 'image/jpeg',
      });
      expect(content).toHaveLength(2);
      const info = JSON.parse(content[0].text!) as {
        photos: { shown: boolean; reason?: string; width?: number }[];
      };
      expect(info.photos[0]).toMatchObject({ shown: true, width: 512 });
      // Internal addresses are never fetched.
      expect(info.photos[1]).toMatchObject({
        shown: false,
        reason: 'host not allowed',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      getSpy.mockRestore();
    }
  });

  it('stages per-item details from the assistant and merges item specifics', async () => {
    env.MCP_ACTIONS_ENABLED = 'true';
    const { tokens: t } = await connect(writer.email, true);
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    const first = await callTool(t.access_token, 'propose_item_details', {
      vertical: 'fashion',
      items: [
        {
          id: a,
          changes: {
            title: 'Levi’s 501 Jeans W32 L34',
            verticalAttributes: { Size: 'W32' },
          },
          note: 'size from waist tag',
        },
        { id: b, changes: { brand: 'Levi’s' } },
      ],
    });
    expect(first.isError).toBe(false);
    const approvalId = first.json().approvalId as string;
    const bad = await callTool(t.access_token, 'propose_item_details', {
      vertical: 'fashion',
      items: [
        { id: c, changes: { verticalAttributes: { _sellerpundit: 'x' } } },
      ],
      appendTo: approvalId,
    });
    expect(bad.isError).toBe(true);
    const more = await callTool(t.access_token, 'propose_item_details', {
      vertical: 'fashion',
      items: [{ id: c, changes: { verticalAttributes: { Colour: 'Blue' } } }],
      appendTo: approvalId,
    });
    expect(more.json()).toMatchObject({ approvalId, items: 3 });

    const controller = moduleRef.get(McpApprovalsController);
    const detail = await controller.detail(
      { id: writer.id } as User,
      approvalId,
    );
    expect(detail.approval.summary).toMatchObject({
      items: 3,
      fields: { title: 1, verticalAttributes: 2, brand: 1 },
    });
    const approved = await controller.approve(
      webReq(writer.id),
      { id: writer.id } as User,
      approvalId,
    );

    const patches: { path: string; body: Record<string, unknown> }[] = [];
    onRequest = (method, path, opts) => {
      if (method === 'GET') {
        return {
          price: 20,
          verticalAttributes: {
            Colour: 'Red',
            Size: 'M',
            _sellerpundit: { Price: 9 },
          },
        };
      }
      if (method === 'PATCH') {
        patches.push({ path, body: opts.body as Record<string, unknown> });
        return {};
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    await moduleRef.get(McpActionRunner).run(approved.actionId!);
    expect(patches).toHaveLength(3);
    const forA = patches.find((x) => x.path.endsWith(a))!;
    // Existing specifics, internal keys included, are kept.
    expect(forA.body.verticalAttributes).toEqual({
      Colour: 'Red',
      Size: 'W32',
      _sellerpundit: { Price: 9 },
    });
    expect(
      writeCalls
        .filter((w) => w.path.endsWith(a))
        .every((w) => w.query?.organizationId === 'ws-1'),
    ).toBe(true);
    const forB = patches.find((x) => x.path.endsWith(b))!;
    expect(forB.body).toEqual({ brand: 'Levi’s' });
  }, 30_000);

  it('stages photos, then attaches them with WebP variants after approval', async () => {
    env.MCP_ACTIONS_ENABLED = 'true';
    const { tokens: t } = await connect(writer.email, true);
    const item = randomUUID();
    const big = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: '#38c' },
    })
      .jpeg()
      .toBuffer();
    const tiny = await sharp({
      create: { width: 200, height: 150, channels: 3, background: '#38c' },
    })
      .jpeg()
      .toBuffer();
    objects.set('catalog-images/other/big.jpg', big);
    objects.set('catalog-images/other/tiny.jpg', tiny);
    const res = await callTool(t.access_token, 'propose_item_images', {
      vertical: 'automotive',
      items: [
        {
          id: item,
          imageUrls: [
            '/api/storage/serve/catalog-images/other/big.jpg',
            '/api/storage/serve/catalog-images/other/tiny.jpg',
            'https://10.0.0.5/x.jpg',
          ],
          position: 'start',
        },
      ],
    });
    expect(res.isError).toBe(false);
    const prepared = res.json() as {
      approvalId: string;
      notStaged: { reason: string }[];
    };
    expect(prepared.notStaged.map((f) => f.reason)).toEqual([
      expect.stringContaining('too small'),
      expect.stringContaining('IP-address'),
    ]);
    const stagedKey = [...objects.keys()].find((k) =>
      k.startsWith(`catalog-images/mcp/automotive/${item}/`),
    );
    expect(stagedKey).toBeDefined();
    expect(variantJobs).not.toContain(stagedKey); // nothing queued before approval

    const approved = await moduleRef
      .get(McpApprovalsController)
      .approve(
        webReq(writer.id),
        { id: writer.id } as User,
        prepared.approvalId,
      );
    const stagedUrl = `https://realtrack-images.s3.amazonaws.com/${stagedKey!}`;
    const calls: { method: string; path: string; body?: unknown }[] = [];
    onRequest = (method, path, opts) => {
      calls.push({ method, path, body: opts.body });
      if (method === 'GET') {
        return { listing: { itemPhotoUrl: `https://old/1.jpg|${stagedUrl}` } };
      }
      return {};
    };
    await moduleRef.get(McpActionRunner).run(approved.actionId!);
    expect(variantJobs).toContain(stagedKey);
    expect(calls).toEqual([
      {
        method: 'PATCH',
        path: `/inventory/listings/${item}/images`,
        body: { imageUrls: [stagedUrl] },
      },
      { method: 'GET', path: `/listings/${item}`, body: undefined },
      {
        method: 'PATCH',
        path: `/inventory/listings/${item}/images/reorder`,
        body: { imageUrls: [stagedUrl, 'https://old/1.jpg'] },
      },
    ]);
  }, 30_000);

  it('stages MVL-checked fitment and merges it into the catalogue product', async () => {
    env.MCP_ACTIONS_ENABLED = 'true';
    const { tokens: t } = await connect(writer.email, true);
    const [a, b, catA] = [randomUUID(), randomUUID(), randomUUID()];
    const getSpy = jest
      .spyOn(moduleRef.get(McpInternalApi), 'get')
      .mockImplementation(async (_u, path) => {
        if (path === `/listings/${a}`) {
          return {
            listing: { title: 'Brake caliper', customLabelSku: 'BC-1' },
            catalogProduct: { id: catA },
          };
        }
        if (path === `/listings/${b}`)
          return { listing: { title: 'Orphan' }, catalogProduct: null };
        return {};
      });
    const validations: {
      rows: Record<string, string>[];
      marketplace: string;
    }[] = [];
    onRequest = (method, path, opts) => {
      if (method === 'POST' && path === '/fitment/ebay-mvl/validate-batch') {
        const body = opts.body as {
          rows: Record<string, string>[];
          marketplace: string;
        };
        validations.push(body);
        // eBay knows the Camry but not the made-up "Camri".
        const accepted = body.rows
          .filter((r) => r.Model === 'Camry')
          .map((r) => ({ ...r, MvlStatus: 'valid' }));
        return {
          accepted,
          validCount: accepted.length,
          needsReviewCount: 0,
          rejectedCount: body.rows.length - accepted.length,
          apiUnavailable: false,
        };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    try {
      const bad = await callTool(t.access_token, 'propose_fitment', {
        items: [
          {
            id: a,
            vehicles: [
              { make: 'Toyota', model: 'Camry', yearFrom: 2017, yearTo: 2012 },
            ],
          },
        ],
      });
      expect(bad.isError).toBe(true);

      const callsBefore = writeCalls.length;
      const res = await callTool(t.access_token, 'propose_fitment', {
        marketplace: 'US',
        items: [
          {
            id: a,
            mode: 'merge',
            vehicles: [
              {
                make: 'Toyota',
                model: 'Camry',
                yearFrom: 2015,
                yearTo: 2017,
                trim: 'LE',
                notes: 'Front',
              },
              { make: 'Toyota', model: 'Camri', year: 2016 },
            ],
            note: 'OEM 47750-06200 on the casting',
          },
          { id: b, vehicles: [{ make: 'Toyota', model: 'Camry', year: 2015 }] },
        ],
      });
      expect(res.isError).toBe(false);
      const prepared = res.json() as {
        approvalId: string;
        preview: {
          vehicleRows: unknown;
          itemFitment: { counts: unknown; vehicles: string[] }[];
        };
        problems: { item: string; reason: string }[];
      };
      expect(validations[0].rows).toHaveLength(4); // 3 years + 1
      expect(prepared.preview.vehicleRows).toEqual({
        valid: 3,
        needsReview: 0,
        rejected: 1,
      });
      expect(prepared.preview.itemFitment[0].vehicles[0]).toBe(
        '2015 Toyota Camry LE',
      );
      expect(prepared.problems.map((x) => x.item)).toEqual([a, b]);
      expect(prepared.problems[0].reason).toContain('2016 Toyota Camri');
      expect(prepared.problems[1].reason).toContain('no catalogue product');
      // Preparing only ran the read-only vehicle list checks.
      expect(
        writeCalls
          .slice(callsBefore)
          .every((w) => w.path === '/fitment/ebay-mvl/validate-batch'),
      ).toBe(true);

      const approved = await moduleRef
        .get(McpApprovalsController)
        .approve(
          webReq(writer.id),
          { id: writer.id } as User,
          prepared.approvalId,
        );
      const patches: Record<string, unknown>[] = [];
      onRequest = (method, path, opts) => {
        if (method === 'GET' && path === `/catalog-products/${catA}`) {
          return {
            fitmentData: [
              {
                Make: 'Honda',
                Model: 'Civic',
                Year: '2010',
                MvlStatus: 'valid',
              },
              {
                Make: 'TOYOTA',
                Model: 'Camry',
                Year: '2015',
                Trim: 'LE',
                MvlStatus: 'needs_review',
              },
            ],
            // Publishing prefers valid fitmentRows; they must not be lost.
            fitmentRows: [
              {
                Make: 'Ford',
                Model: 'F-150',
                Year: '2018',
                MvlStatus: 'valid',
              },
            ],
          };
        }
        if (method === 'PATCH' && path === `/catalog-products/${catA}`) {
          patches.push(opts.body as Record<string, unknown>);
          return {};
        }
        throw new Error(`unexpected ${method} ${path}`);
      };
      await moduleRef.get(McpActionRunner).run(approved.actionId!);
      const rows = patches[0].fitmentData as Record<string, string>[];
      expect(
        rows.map((r) => `${r.Year} ${r.Make} ${r.Model} ${r.MvlStatus}`),
      ).toEqual([
        '2010 Honda Civic valid',
        '2015 Toyota Camry valid', // same vehicle: the new, valid row wins
        '2018 Ford F-150 valid',
        '2016 Toyota Camry valid',
        '2017 Toyota Camry valid',
      ]);
      // Both columns get the same list (publish reads fitmentRows first).
      expect(patches[0].fitmentRows).toEqual(patches[0].fitmentData);
    } finally {
      getSpy.mockRestore();
    }
  }, 30_000);

  it('revises live eBay listings after approved fitment, and halts when the allowance is low', async () => {
    env.MCP_ACTIONS_ENABLED = 'true';
    const { tokens: t } = await connect(writer.email, true);
    const [a, b, catA, catB] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const getSpy = jest
      .spyOn(moduleRef.get(McpInternalApi), 'get')
      .mockImplementation(async (_u, path) => {
        if (path === `/listings/${a}`)
          return {
            listing: { title: 'Caliper A', customLabelSku: 'A-1' },
            catalogProduct: { id: catA },
          };
        if (path === `/listings/${b}`)
          return {
            listing: { title: 'Caliper B', customLabelSku: 'B-1' },
            catalogProduct: { id: catB },
          };
        if (path === `/ebay-fitment/products/${catA}/targets`) {
          return {
            compatibilityRows: 3,
            targets: [
              { itemId: '111', access: true, storeName: 'Store One' },
              { itemId: '112', access: true, storeName: 'Store Two' },
              { itemId: '113', access: false, storeName: 'Other' },
            ],
          };
        }
        if (path === `/ebay-fitment/products/${catB}/targets`) {
          return {
            compatibilityRows: 2,
            targets: [{ itemId: '221', access: true, storeName: 'Store One' }],
          };
        }
        return {};
      });
    onRequest = (method, path, opts) => {
      if (path === '/fitment/ebay-mvl/validate-batch') {
        const rows = (opts.body as { rows: Record<string, string>[] }).rows;
        return {
          accepted: rows.map((r) => ({ ...r, MvlStatus: 'valid' })),
          validCount: rows.length,
          needsReviewCount: 0,
          rejectedCount: 0,
        };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    try {
      const res = await callTool(t.access_token, 'propose_fitment', {
        reviseLive: true,
        items: [
          { id: a, vehicles: [{ make: 'Toyota', model: 'Camry', year: 2015 }] },
          { id: b, vehicles: [{ make: 'Toyota', model: 'Camry', year: 2016 }] },
        ],
      });
      const prepared = res.json() as {
        approvalId: string;
        preview: {
          reviseLiveListings: string;
          itemFitment: { liveListingsToRevise: number }[];
        };
      };
      expect(prepared.preview.reviseLiveListings).toBe(
        '3 live eBay listing(s), about 9 Trading calls',
      );
      expect(
        prepared.preview.itemFitment.map((i) => i.liveListingsToRevise),
      ).toEqual([2, 1]);

      const approved = await moduleRef
        .get(McpApprovalsController)
        .approve(
          webReq(writer.id),
          { id: writer.id } as User,
          prepared.approvalId,
        );
      const revises: string[] = [];
      onRequest = (method, path, opts) => {
        if (method === 'GET' && path.startsWith('/catalog-products/'))
          return { fitmentData: [], fitmentRows: null };
        if (method === 'PATCH') return {};
        if (method === 'GET' && path.endsWith('/targets')) {
          return path.includes(catA)
            ? {
                targets: [
                  { itemId: '111', access: true },
                  { itemId: '112', access: true },
                  { itemId: '113', access: false },
                  {
                    itemId: '114',
                    access: true,
                    revisable: false,
                    skipReason:
                      'synced listing whose title does not show the product’s part number',
                  },
                ],
              }
            : { targets: [{ itemId: '221', access: true }] };
        }
        if (method === 'POST' && path.endsWith('/revise')) {
          const id = (opts.body as { itemIds: string[] }).itemIds[0];
          revises.push(id);
          if (id === '112')
            return {
              results: [
                { itemId: id, status: 'failed', message: 'eBay error 21916' },
              ],
            };
          if (id === '221')
            throw new InternalApiError(
              503,
              'eBay Trading API allowance is low',
            );
          return { results: [{ itemId: id, status: 'revised' }] };
        }
        throw new Error(`unexpected ${method} ${path}`);
      };
      await moduleRef.get(McpActionRunner).run(approved.actionId!);
      expect(revises).toEqual(['111', '112', '221']); // 113: no access, never sent
      const status = (
        await callTool(t.access_token, 'get_action_status', {
          actionId: approved.actionId,
        })
      ).json() as {
        status: string;
        progress: { done: number };
        notes: string[];
        errors: { item?: string; message: string }[];
      };
      // Both fitments saved; the run stopped at the low allowance.
      expect(status.status).toBe('failed');
      expect(status.progress.done).toBe(2);
      expect(status.errors[0].message).toContain('allowance is low');
      expect(status.notes.join(' ')).toContain(
        'Live eBay listings: 1 revised, 1 failed, 0 ended, 1 skipped (part number not in title).',
      );
      expect(
        status.errors.some(
          (e) =>
            e.item?.endsWith('eBay 114') && e.message.includes('not revised'),
        ),
      ).toBe(true);
    } finally {
      getSpy.mockRestore();
    }
  }, 30_000);

  it('prepares revise_live_fitment only for items with fitment and revisable listings', async () => {
    env.MCP_ACTIONS_ENABLED = 'true';
    const { tokens: t } = await connect(writer.email, true);
    const [a, b, catA, catB] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const getSpy = jest
      .spyOn(moduleRef.get(McpInternalApi), 'get')
      .mockImplementation(async (_u, path) => {
        if (path === `/listings/${a}`)
          return { listing: { title: 'A' }, catalogProduct: { id: catA } };
        if (path === `/listings/${b}`)
          return { listing: { title: 'B' }, catalogProduct: { id: catB } };
        if (path === `/ebay-fitment/products/${catA}/targets`)
          return {
            compatibilityRows: 4,
            targets: [{ itemId: '1', access: true, storeName: 'S1' }],
          };
        if (path === `/ebay-fitment/products/${catB}/targets`)
          return {
            compatibilityRows: 0,
            targets: [{ itemId: '2', access: true, storeName: 'S1' }],
          };
        return {};
      });
    try {
      const res = await callTool(t.access_token, 'revise_live_fitment', {
        ids: [a, b],
      });
      const body = res.json() as {
        approvalId: string;
        preview: { liveListings: number };
        problems: { item: string; reason: string }[];
      };
      expect(body.preview.liveListings).toBe(1);
      expect(body.problems).toEqual([
        {
          item: b,
          reason: expect.stringContaining('would remove compatibility'),
        },
      ]);
    } finally {
      getSpy.mockRestore();
    }
  });

  it('rotates refresh tokens and revokes the whole grant', async () => {
    const { client, tokens: t } = await connect();
    const refreshed = await http()
      .post('/api/mcp/oauth/token')
      .type('form')
      .send({
        grant_type: 'refresh_token',
        refresh_token: t.refresh_token,
        client_id: client.client_id,
      });
    expect(refreshed.status).toBe(200);
    const reused = await http().post('/api/mcp/oauth/token').type('form').send({
      grant_type: 'refresh_token',
      refresh_token: t.refresh_token,
      client_id: client.client_id,
    });
    expect(reused.body.error).toBe('invalid_grant');

    const ok = await rpc(refreshed.body.access_token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'ping',
    });
    expect(ok.body.result).toEqual({});

    await http()
      .post('/api/mcp/oauth/revoke')
      .type('form')
      .send({
        token: refreshed.body.refresh_token,
        client_id: client.client_id,
      })
      .expect(200);
    const revoked = await rpc(refreshed.body.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'ping',
    });
    expect(revoked.status).toBe(401);
    expect(revoked.headers['www-authenticate']).toContain('invalid_token');
  });

  it('stops accepting tokens when the user loses mcp.connect', async () => {
    const { tokens: t } = await connect();
    permissions.get(admin.id)!.delete('mcp.connect');
    try {
      const res = await rpc(t.access_token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'ping',
      });
      expect(res.status).toBe(401);
    } finally {
      permissions.get(admin.id)!.add('mcp.connect');
    }
  });

  it('authenticates confidential clients', async () => {
    const client = await registerClient({
      token_endpoint_auth_method: 'client_secret_post',
    });
    expect(client.client_secret).toBeDefined();
    const { res, verifier } = await authorize(client.client_id);
    const code = new URL(res.headers.location).searchParams.get('code');
    const noSecret = await http()
      .post('/api/mcp/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: client.client_id,
      });
    expect(noSecret.status).toBe(401);
    expect(noSecret.body.error).toBe('invalid_client');
  });
});

describe('MCP helpers', () => {
  it('treats internal addresses as private', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '169.254.169.254',
      '172.20.0.1',
      '192.168.1.1',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    expect(isPrivateAddress('34.196.184.100')).toBe(false);
  });

  it('checks field changes per vertical', () => {
    expect(normalizeChanges('fashion', { price: '12.5', quantity: 3 })).toEqual(
      { price: 12.5, quantity: 3 },
    );
    expect(() => normalizeChanges('fashion', { mpn: 'X' })).toThrow(
      'cannot be edited',
    );
    expect(() =>
      normalizeChanges('automotive', { startPrice: '12.345' }),
    ).toThrow('startPrice');
    expect(() => normalizeChanges('fashion', { quantity: 1.5 })).toThrow(
      'whole number',
    );
    expect(() => normalizeChanges('automotive', {})).toThrow('empty');
  });

  it('validates tool arguments strictly', () => {
    const schema = {
      type: 'object' as const,
      properties: {
        id: { type: 'string' as const, format: 'uuid' as const },
        limit: {
          type: 'integer' as const,
          minimum: 1,
          maximum: 50,
          default: 10,
        },
        mode: { type: 'string' as const, enum: ['a', 'b'] },
      },
      additionalProperties: false as const,
    };
    expect(validateArgs(schema, {})).toEqual({ limit: 10 });
    expect(validateArgs(schema, { limit: '5', mode: 'a' })).toEqual({
      limit: 5,
      mode: 'a',
    });
    expect(() => validateArgs(schema, { extra: 1 })).toThrow(
      /Unknown argument/,
    );
    expect(() => validateArgs(schema, { id: 'nope' })).toThrow(/UUID/);
    expect(() => validateArgs(schema, { limit: 51 })).toThrow(/at most 50/);
    expect(() => validateArgs(schema, { mode: 'c' })).toThrow(/one of/);
  });

  it('removes credentials and shortens long strings', () => {
    const out = sanitize(
      {
        title: 'x'.repeat(50),
        ebayAccount: { refreshToken: 'r', name: 'n' },
        clientSecret: 's',
        nested: [{ apiKey: 'k', ok: 1 }],
      },
      { maxString: 10 },
    ) as Record<string, unknown>;
    expect(out).toEqual({
      title: 'xxxxxxxxxx… [40 more characters]',
      ebayAccount: { name: 'n' },
      nested: [{ ok: 1 }],
    });
  });
});
