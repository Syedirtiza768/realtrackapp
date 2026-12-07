/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment -- in-memory repository/Redis fakes and untyped supertest response bodies */
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { FindOperator } from 'typeorm';
import { AuthAuditService } from '../auth/auth-audit.service.js';
import { User } from '../auth/entities/user.entity.js';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { RbacService } from '../rbac/rbac.service.js';
import { McpOAuthClient } from './entities/mcp-oauth-client.entity.js';
import { McpOAuthToken } from './entities/mcp-oauth-token.entity.js';
import { validateArgs } from './mcp-args.js';
import { McpInternalApi } from './mcp-internal-api.js';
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
  async set(key: string, value: string): Promise<'OK'> {
    this.store.set(key, value);
    return 'OK';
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

  beforeAll(async () => {
    users = new MemoryRepo();
    tokens = new MemoryRepo();
    const passwordHash = bcrypt.hashSync(PASSWORD, 4);
    for (const u of [admin, viewer]) {
      await users.save({
        ...u,
        name: u.email,
        role: 'admin',
        active: true,
        passwordHash,
        passwordChangeRequired: false,
      });
    }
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
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [McpOAuthController, McpController],
      providers: [
        McpConfig,
        McpOAuthService,
        McpToolsService,
        McpServerService,
        { provide: McpInternalApi, useValue: fakeApi },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'MCP_PUBLIC_BASE_URL'
                ? 'https://omni.example.test'
                : undefined,
          },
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
        { provide: AuthAuditService, useValue: { log: async () => undefined } },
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
      });
    return { res, verifier };
  }

  async function connect() {
    const client = await registerClient();
    const { res, verifier } = await authorize(client.client_id);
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
      tokens: tokenRes.body as { access_token: string; refresh_token: string },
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
