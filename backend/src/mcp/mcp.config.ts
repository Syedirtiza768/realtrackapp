import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** The OAuth scope every connection gets: read access as the signed-in user. */
export const MCP_SCOPE = 'omni.read';

/**
 * Granted only when the user ticks "Also allow changes" on the consent page:
 * the action tools (edit products, apply PIM suggestions, publish to eBay)
 * appear, still limited by the user's own permissions and confirmed per run.
 */
export const MCP_WRITE_SCOPE = 'omni.write';

export const hasWriteScope = (scope: string | null | undefined): boolean =>
  (scope ?? '').split(/\s+/).includes(MCP_WRITE_SCOPE);

/** Permission a user needs to connect an AI assistant and to keep it connected. */
export const MCP_CONNECT_PERMISSION = 'mcp.connect';

/** Permission a user needs for the action tools and to approve their runs. */
export const MCP_WRITE_PERMISSION = 'mcp.write';

/** Claim on the JWTs McpInternalApi mints; such tokens can never approve. */
export const MCP_INTERNAL_CLAIM = 'mcp';

/** Redirect hosts accepted at client registration unless MCP_OAUTH_REDIRECT_HOSTS says otherwise. */
const DEFAULT_REDIRECT_HOSTS = [
  'claude.ai',
  'claude.com',
  'chatgpt.com',
  'chat.openai.com',
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * URLs and limits for the MCP server and its OAuth endpoints.
 *
 * The public origin comes from MCP_PUBLIC_BASE_URL, then FRONTEND_BASE_URL,
 * then https://app.omnicoreholding.com in production (the same fallback the
 * eBay OAuth callback uses). It cannot be read from request headers: TLS ends
 * at the host nginx, so the backend only ever sees http.
 */
@Injectable()
export class McpConfig {
  constructor(private readonly config: ConfigService) {}

  get baseUrl(): string {
    const configured =
      this.config.get<string>('MCP_PUBLIC_BASE_URL')?.trim() ||
      this.config.get<string>('FRONTEND_BASE_URL')?.trim();
    const fallback =
      process.env.NODE_ENV === 'production'
        ? 'https://app.omnicoreholding.com'
        : `http://localhost:${process.env.PORT ?? 4191}`;
    return (configured || fallback).replace(/\/+$/, '');
  }

  /** OAuth issuer. Its metadata is served at /.well-known/oauth-authorization-server. */
  get issuer(): string {
    return this.baseUrl;
  }

  /** The MCP endpoint, which is also the OAuth protected resource (RFC 8707). */
  get resource(): string {
    return `${this.baseUrl}/api/mcp`;
  }

  get resourceMetadataUrl(): string {
    return `${this.baseUrl}/.well-known/oauth-protected-resource/api/mcp`;
  }

  oauthUrl(path: string): string {
    return `${this.baseUrl}/api/mcp/oauth/${path}`;
  }

  /** Where tool calls send their in-process API requests. */
  get internalApiBase(): string {
    const configured = this.config.get<string>('MCP_INTERNAL_API_BASE')?.trim();
    return (
      configured || `http://127.0.0.1:${process.env.PORT ?? 4191}/api`
    ).replace(/\/+$/, '');
  }

  /** Server-wide switch for the action tools. Off unless MCP_ACTIONS_ENABLED=true. */
  get actionsEnabled(): boolean {
    return this.config.get<string>('MCP_ACTIONS_ENABLED')?.trim() === 'true';
  }

  /** A run refuses price changes larger than this, per item (default 30%). */
  get maxPriceChangePct(): number {
    return this.positiveInt('MCP_MAX_PRICE_CHANGE_PCT', 30);
  }

  /** The web page where the user approves or rejects prepared actions. */
  approvalUrl(id?: string): string {
    return `${this.baseUrl}/ai-approvals${id ? `/${id}` : ''}`;
  }

  get accessTokenTtlSeconds(): number {
    return this.positiveInt('MCP_ACCESS_TOKEN_TTL_SECONDS', 3600);
  }

  get refreshTokenTtlSeconds(): number {
    return this.positiveInt('MCP_REFRESH_TOKEN_TTL_DAYS', 30) * 86_400;
  }

  /**
   * Registration accepts a redirect URI only on these hosts (https), or on a
   * loopback host (http or https, any port) for desktop and CLI clients.
   * "*" accepts any https host.
   */
  get allowedRedirectHosts(): string[] {
    const raw = this.config.get<string>('MCP_OAUTH_REDIRECT_HOSTS')?.trim();
    if (!raw) return DEFAULT_REDIRECT_HOSTS;
    return raw
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
  }

  isAllowedRedirectUri(value: string): boolean {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    if (url.hash || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (LOOPBACK_HOSTS.has(host)) {
      return url.protocol === 'http:' || url.protocol === 'https:';
    }
    if (url.protocol !== 'https:') return false;
    const allowed = this.allowedRedirectHosts;
    if (allowed.includes('*')) return true;
    return allowed.some((h) => host === h || host.endsWith(`.${h}`));
  }

  /** A `resource` parameter names this server if it matches the MCP endpoint or the origin. */
  isOwnResource(value: string): boolean {
    const normalized = value.trim().replace(/\/+$/, '');
    return normalized === this.resource || normalized === this.baseUrl;
  }

  private positiveInt(key: string, fallback: number): number {
    const value = Number(this.config.get<string>(key));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }
}
