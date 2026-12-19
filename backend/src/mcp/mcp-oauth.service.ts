import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import type Redis from 'ioredis';
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { IsNull, Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity.js';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { RbacService } from '../rbac/rbac.service.js';
import { McpOAuthClient } from './entities/mcp-oauth-client.entity.js';
import { McpOAuthToken } from './entities/mcp-oauth-token.entity.js';
import {
  MCP_CONNECT_PERMISSION,
  MCP_SCOPE,
  MCP_WRITE_PERMISSION,
  McpConfig,
} from './mcp.config.js';

/** An RFC 6749 / 7591 error, rendered by the controller as {error, error_description}. */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

/** A validated /authorize request. */
export interface AuthorizeRequest {
  client: McpOAuthClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scope: string;
  resource: string | null;
}

/** Credentials presented at the token or revocation endpoint. */
export interface ClientCredentials {
  clientId?: string;
  clientSecret?: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface AuthenticatedMcpToken {
  user: User;
  token: McpOAuthToken;
  permissions: Set<string>;
}

interface StoredCode {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string | null;
}

const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'];
const GRANT_TYPES = ['authorization_code', 'refresh_token'];
const CODE_TTL_SECONDS = 600;
const CODE_PREFIX = 'mcp:oauth:code:';
const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const PKCE_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60_000;

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

export const pkceS256 = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');

const randomToken = (prefix: string): string =>
  `${prefix}${randomBytes(32).toString('base64url')}`;

const safeEqualHex = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
};

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

/**
 * OAuth 2.1 authorization server for the MCP connector: dynamic client
 * registration, authorization codes with mandatory PKCE (S256), rotating
 * refresh tokens and revocation. Users sign in with their Omni Core email and
 * password; the resulting token acts as that user and needs the
 * `mcp.connect` permission at every use.
 */
@Injectable()
export class McpOAuthService {
  private readonly logger = new Logger(McpOAuthService.name);

  constructor(
    @InjectRepository(McpOAuthClient)
    private readonly clients: Repository<McpOAuthClient>,
    @InjectRepository(McpOAuthToken)
    private readonly tokens: Repository<McpOAuthToken>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @Inject(APP_REDIS) private readonly redis: Redis,
    private readonly rbac: RbacService,
    private readonly cfg: McpConfig,
  ) {}

  // ── Dynamic client registration (RFC 7591) ──────────────────────────

  async registerClient(body: unknown): Promise<Record<string, unknown>> {
    const meta = (body ?? {}) as Record<string, unknown>;

    const redirectUris = meta.redirect_uris;
    if (
      !Array.isArray(redirectUris) ||
      redirectUris.length === 0 ||
      redirectUris.length > 10 ||
      !redirectUris.every((u) => typeof u === 'string' && u.length <= 500)
    ) {
      throw new OAuthError(
        'invalid_redirect_uri',
        'redirect_uris must be a list of 1 to 10 URLs',
      );
    }
    const rejected = (redirectUris as string[]).filter(
      (u) => !this.cfg.isAllowedRedirectUri(u),
    );
    if (rejected.length > 0) {
      throw new OAuthError(
        'invalid_redirect_uri',
        `Redirect URI not allowed on this server: ${rejected.join(', ')}`,
      );
    }

    const authMethod =
      str(meta.token_endpoint_auth_method) ?? 'client_secret_basic';
    if (!AUTH_METHODS.includes(authMethod)) {
      throw new OAuthError(
        'invalid_client_metadata',
        `token_endpoint_auth_method must be one of ${AUTH_METHODS.join(', ')}`,
      );
    }

    const grantTypes = Array.isArray(meta.grant_types)
      ? (meta.grant_types as unknown[])
      : ['authorization_code', 'refresh_token'];
    if (
      !grantTypes.every((g) => typeof g === 'string' && GRANT_TYPES.includes(g))
    ) {
      throw new OAuthError(
        'invalid_client_metadata',
        `grant_types may only contain ${GRANT_TYPES.join(', ')}`,
      );
    }
    if (
      Array.isArray(meta.response_types) &&
      !(meta.response_types as unknown[]).every((r) => r === 'code')
    ) {
      throw new OAuthError(
        'invalid_client_metadata',
        'response_types may only contain code',
      );
    }

    const clientName = (str(meta.client_name) ?? 'MCP client').slice(0, 200);
    const clientUriRaw = str(meta.client_uri);
    const clientUri =
      clientUriRaw &&
      /^https:\/\//i.test(clientUriRaw) &&
      clientUriRaw.length <= 500
        ? clientUriRaw
        : null;

    const clientId = `omni-mcp-${randomUUID()}`;
    const clientSecret = authMethod === 'none' ? null : randomToken('omcs_');

    const saved = await this.clients.save(
      this.clients.create({
        clientId,
        clientSecretHash: clientSecret ? sha256Hex(clientSecret) : null,
        clientName,
        redirectUris: redirectUris as string[],
        tokenEndpointAuthMethod: authMethod,
        clientUri,
        lastUsedAt: null,
      }),
    );
    this.logger.log(
      `Registered MCP client ${clientId} "${clientName}" (${authMethod}) for ${(
        redirectUris as string[]
      )
        .map((u) => new URL(u).host)
        .join(', ')}`,
    );

    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(saved.createdAt.getTime() / 1000),
      ...(clientSecret
        ? { client_secret: clientSecret, client_secret_expires_at: 0 }
        : {}),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
      ...(clientUri ? { client_uri: clientUri } : {}),
    };
  }

  // ── Authorization endpoint ──────────────────────────────────────────

  /**
   * Checks the client and redirect URI first. Problems with those cannot be
   * sent to the redirect URI, so they come back as `fatal`; every later
   * problem is `redirect`, to be returned to the client.
   */
  async validateAuthorizeRequest(params: Record<string, unknown>): Promise<
    | { ok: true; request: AuthorizeRequest }
    | { ok: false; fatal: true; message: string }
    | {
        ok: false;
        fatal: false;
        redirectUri: string;
        state: string | null;
        error: OAuthError;
      }
  > {
    const clientId = str(params.client_id);
    if (!clientId) {
      return { ok: false, fatal: true, message: 'Missing client_id.' };
    }
    const client = await this.findClient(clientId);
    if (!client) {
      return {
        ok: false,
        fatal: true,
        message:
          'This connector is not registered with Omni Core. Remove it and add it again.',
      };
    }

    const requested = str(params.redirect_uri);
    let redirectUri: string | undefined;
    if (requested) {
      redirectUri = client.redirectUris.includes(requested)
        ? requested
        : undefined;
    } else if (client.redirectUris.length === 1) {
      redirectUri = client.redirectUris[0];
    }
    if (!redirectUri) {
      return {
        ok: false,
        fatal: true,
        message: 'The redirect URI does not match this connector registration.',
      };
    }

    const state = str(params.state) ?? null;
    const fail = (error: string, description: string) => ({
      ok: false as const,
      fatal: false as const,
      redirectUri: redirectUri,
      state,
      error: new OAuthError(error, description),
    });

    if (params.response_type !== 'code') {
      return fail('unsupported_response_type', 'response_type must be code');
    }
    const codeChallenge = str(params.code_challenge);
    if (!codeChallenge || !PKCE_CHALLENGE.test(codeChallenge)) {
      return fail('invalid_request', 'A PKCE code_challenge is required');
    }
    if (params.code_challenge_method !== 'S256') {
      return fail('invalid_request', 'code_challenge_method must be S256');
    }
    const resource = str(params.resource) ?? null;
    if (resource && !this.cfg.isOwnResource(resource)) {
      return fail('invalid_target', 'Unknown resource');
    }

    return {
      ok: true,
      request: {
        client,
        redirectUri,
        state,
        codeChallenge,
        // One scope exists; whatever was asked for, this is what is granted.
        scope: MCP_SCOPE,
        resource,
      },
    };
  }

  /** Email + password check for the consent page. Returns null on any mismatch. */
  async authenticateUser(
    email: string,
    password: string,
  ): Promise<User | null> {
    if (!email || !password || Buffer.byteLength(password, 'utf8') > 200) {
      return null;
    }
    const user = await this.users.findOne({
      where: { email: email.trim().toLowerCase(), active: true },
      select: [
        'id',
        'email',
        'name',
        'role',
        'active',
        'passwordHash',
        'passwordChangeRequired',
      ],
    });
    if (!user) return null;
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return null;
    return user;
  }

  async userCanConnect(userId: string): Promise<boolean> {
    return this.rbac.userHasPermission(userId, MCP_CONNECT_PERMISSION);
  }

  /** Whether "Also allow changes" may be granted to this user. */
  async userCanWrite(userId: string): Promise<boolean> {
    return this.rbac.userHasPermission(userId, MCP_WRITE_PERMISSION);
  }

  async issueCode(request: AuthorizeRequest, userId: string): Promise<string> {
    const code = randomToken('omac_');
    const stored: StoredCode = {
      clientId: request.client.clientId,
      userId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      scope: request.scope,
      resource: request.resource,
    };
    await this.redis.set(
      CODE_PREFIX + sha256Hex(code),
      JSON.stringify(stored),
      'EX',
      CODE_TTL_SECONDS,
    );
    return code;
  }

  buildRedirect(
    redirectUri: string,
    params: Record<string, string | null | undefined>,
  ): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      if (value != null) url.searchParams.set(key, value);
    }
    url.searchParams.set('iss', this.cfg.issuer);
    return url.toString();
  }

  // ── Token endpoint ──────────────────────────────────────────────────

  async token(
    body: Record<string, unknown>,
    credentials: ClientCredentials,
  ): Promise<TokenResponse> {
    const grantType = str(body.grant_type);
    if (grantType === 'authorization_code') {
      return this.exchangeCode(body, credentials);
    }
    if (grantType === 'refresh_token') {
      return this.refresh(body, credentials);
    }
    throw new OAuthError(
      'unsupported_grant_type',
      'grant_type must be authorization_code or refresh_token',
    );
  }

  private async exchangeCode(
    body: Record<string, unknown>,
    credentials: ClientCredentials,
  ): Promise<TokenResponse> {
    const client = await this.authenticateClient(credentials);
    const code = str(body.code);
    if (!code) throw new OAuthError('invalid_request', 'code is required');

    const key = CODE_PREFIX + sha256Hex(code);
    // GET + DEL in one transaction: a code can be redeemed once.
    const results = await this.redis.multi().get(key).del(key).exec();
    const raw = results?.[0]?.[1];
    if (typeof raw !== 'string') {
      throw new OAuthError(
        'invalid_grant',
        'Authorization code is invalid or expired',
      );
    }
    const stored = JSON.parse(raw) as StoredCode;

    if (stored.clientId !== client.clientId) {
      throw new OAuthError(
        'invalid_grant',
        'Authorization code was issued to another client',
      );
    }
    const redirectUri = str(body.redirect_uri);
    if (redirectUri && redirectUri !== stored.redirectUri) {
      throw new OAuthError('invalid_grant', 'redirect_uri does not match');
    }
    const verifier = str(body.code_verifier);
    if (!verifier || !PKCE_VERIFIER.test(verifier)) {
      throw new OAuthError(
        'invalid_grant',
        'A valid code_verifier is required',
      );
    }
    if (pkceS256(verifier) !== stored.codeChallenge) {
      throw new OAuthError('invalid_grant', 'PKCE verification failed');
    }
    const resource = str(body.resource);
    if (resource && !this.cfg.isOwnResource(resource)) {
      throw new OAuthError('invalid_target', 'Unknown resource');
    }

    await this.assertUserMayConnect(stored.userId);
    return this.issueTokens(
      client.clientId,
      stored.userId,
      stored.scope,
      stored.resource ?? this.cfg.resource,
      randomUUID(),
    );
  }

  private async refresh(
    body: Record<string, unknown>,
    credentials: ClientCredentials,
  ): Promise<TokenResponse> {
    const client = await this.authenticateClient(credentials);
    const raw = str(body.refresh_token);
    if (!raw)
      throw new OAuthError('invalid_request', 'refresh_token is required');

    const existing = await this.tokens.findOne({
      where: { tokenHash: sha256Hex(raw), kind: 'refresh' },
    });
    if (
      !existing ||
      existing.revokedAt ||
      existing.expiresAt.getTime() <= Date.now() ||
      existing.clientId !== client.clientId
    ) {
      throw new OAuthError(
        'invalid_grant',
        'Refresh token is invalid or expired',
      );
    }
    // Rotation: the old refresh token is spent by exactly one request.
    const spent = await this.tokens.update(
      { id: existing.id, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    if (spent.affected !== 1) {
      throw new OAuthError('invalid_grant', 'Refresh token was already used');
    }

    await this.assertUserMayConnect(existing.userId);
    return this.issueTokens(
      client.clientId,
      existing.userId,
      existing.scope,
      existing.resource ?? this.cfg.resource,
      existing.grantId,
    );
  }

  private async issueTokens(
    clientId: string,
    userId: string,
    scope: string,
    resource: string,
    grantId: string,
  ): Promise<TokenResponse> {
    const accessToken = randomToken('omat_');
    const refreshToken = randomToken('omrt_');
    const now = Date.now();
    await this.tokens.save([
      this.tokens.create({
        tokenHash: sha256Hex(accessToken),
        kind: 'access',
        clientId,
        userId,
        scope,
        resource,
        grantId,
        expiresAt: new Date(now + this.cfg.accessTokenTtlSeconds * 1000),
        revokedAt: null,
        lastUsedAt: null,
      }),
      this.tokens.create({
        tokenHash: sha256Hex(refreshToken),
        kind: 'refresh',
        clientId,
        userId,
        scope,
        resource,
        grantId,
        expiresAt: new Date(now + this.cfg.refreshTokenTtlSeconds * 1000),
        revokedAt: null,
        lastUsedAt: null,
      }),
    ]);
    await this.clients.update({ clientId }, { lastUsedAt: new Date() });
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: this.cfg.accessTokenTtlSeconds,
      refresh_token: refreshToken,
      scope,
    };
  }

  // ── Revocation (RFC 7009) ───────────────────────────────────────────

  /** Revokes the whole grant the token belongs to. Unknown tokens are ignored. */
  async revoke(
    rawToken: string | undefined,
    credentials: ClientCredentials,
  ): Promise<void> {
    const client = await this.authenticateClient(credentials);
    if (!rawToken) throw new OAuthError('invalid_request', 'token is required');
    const token = await this.tokens.findOne({
      where: { tokenHash: sha256Hex(rawToken) },
    });
    if (!token || token.clientId !== client.clientId) return;
    await this.tokens.update(
      { grantId: token.grantId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  // ── Resource server side ────────────────────────────────────────────

  /**
   * Resolves a bearer token sent to /api/mcp. Returns null when the token is
   * unknown, expired or revoked, or when its user is inactive, must change
   * their password, or no longer has `mcp.connect`.
   */
  async authenticateAccessToken(
    raw: string,
  ): Promise<AuthenticatedMcpToken | null> {
    if (!raw.startsWith('omat_') || raw.length > 200) return null;
    const token = await this.tokens.findOne({
      where: { tokenHash: sha256Hex(raw), kind: 'access' },
    });
    if (!token || token.revokedAt || token.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    const user = await this.users.findOne({
      where: { id: token.userId, active: true },
    });
    if (!user || user.passwordChangeRequired) return null;
    const permissions = await this.rbac.getPermissionKeysForUser(user.id);
    if (!permissions.has(MCP_CONNECT_PERMISSION)) return null;

    if (
      !token.lastUsedAt ||
      Date.now() - token.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS
    ) {
      token.lastUsedAt = new Date();
      await this.tokens.update(token.id, { lastUsedAt: token.lastUsedAt });
    }
    return { user, token, permissions };
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  async findClient(clientId: string): Promise<McpOAuthClient | null> {
    if (clientId.length > 100) return null;
    return this.clients.findOne({ where: { clientId } });
  }

  private async authenticateClient(
    credentials: ClientCredentials,
  ): Promise<McpOAuthClient> {
    const clientId = credentials.clientId;
    if (!clientId) {
      throw new OAuthError('invalid_client', 'client_id is required', 401);
    }
    const client = await this.findClient(clientId);
    if (!client) {
      throw new OAuthError('invalid_client', 'Unknown client', 401);
    }
    if (client.clientSecretHash) {
      const secret = credentials.clientSecret;
      if (
        !secret ||
        !safeEqualHex(sha256Hex(secret), client.clientSecretHash)
      ) {
        throw new OAuthError(
          'invalid_client',
          'Client authentication failed',
          401,
        );
      }
    }
    return client;
  }

  private async assertUserMayConnect(userId: string): Promise<void> {
    const user = await this.users.findOne({
      where: { id: userId, active: true },
    });
    if (!user || user.passwordChangeRequired) {
      throw new OAuthError(
        'invalid_grant',
        'The Omni Core account is not active',
      );
    }
    if (!(await this.userCanConnect(userId))) {
      throw new OAuthError(
        'invalid_grant',
        'The Omni Core account is not allowed to connect AI assistants',
      );
    }
  }
}
