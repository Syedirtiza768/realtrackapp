import { Controller, Get, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuthAuditService } from '../auth/auth-audit.service.js';
import { Public } from '../auth/decorators/public.decorator.js';
import {
  CONSENT_PAGE_HEADERS,
  renderConsentPage,
  renderErrorPage,
} from './mcp-consent-page.js';
import {
  type ClientCredentials,
  McpOAuthService,
  OAuthError,
} from './mcp-oauth.service.js';
import { MCP_SCOPE, MCP_WRITE_SCOPE, McpConfig } from './mcp.config.js';

const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'];

/** Paths served outside the global /api prefix (see main.ts). */
export const MCP_WELL_KNOWN_PATHS = [
  '.well-known/oauth-protected-resource',
  '.well-known/oauth-protected-resource/api/mcp',
  '.well-known/oauth-authorization-server',
];

const AUTHORIZE_PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'state',
  'scope',
  'code_challenge',
  'code_challenge_method',
  'resource',
] as const;

function sendOAuthError(res: Response, error: OAuthError): void {
  res.status(error.status).setHeader('Cache-Control', 'no-store');
  if (error.status === 401) {
    res.setHeader('WWW-Authenticate', 'Basic realm="omni-core-mcp"');
  }
  res.json({ error: error.error, error_description: error.description });
}

/** client_id / client_secret from HTTP Basic (RFC 6749 §2.3.1) or the form body. */
function clientCredentials(req: Request): ClientCredentials {
  const basic = /^Basic\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (basic) {
    const decoded = Buffer.from(basic, 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep > 0) {
      const decode = (v: string) => {
        try {
          return decodeURIComponent(v.replace(/\+/g, ' '));
        } catch {
          return v;
        }
      };
      return {
        clientId: decode(decoded.slice(0, sep)),
        clientSecret: decode(decoded.slice(sep + 1)),
      };
    }
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  return {
    clientId: typeof body.client_id === 'string' ? body.client_id : undefined,
    clientSecret:
      typeof body.client_secret === 'string' ? body.client_secret : undefined,
  };
}

/**
 * OAuth 2.1 endpoints for the MCP connector, plus the discovery documents
 * Claude and ChatGPT read before they sign in:
 *
 *   /.well-known/oauth-protected-resource[/api/mcp]   RFC 9728
 *   /.well-known/oauth-authorization-server           RFC 8414
 *   /api/mcp/oauth/register                           RFC 7591
 *   /api/mcp/oauth/authorize                          sign-in + consent page
 *   /api/mcp/oauth/token                              code + refresh grants
 *   /api/mcp/oauth/revoke                             RFC 7009
 *
 * The /.well-known paths sit at the site root; the frontend nginx forwards
 * them to the backend (docker/nginx.conf).
 */
@ApiExcludeController()
@Controller()
export class McpOAuthController {
  constructor(
    private readonly oauth: McpOAuthService,
    private readonly cfg: McpConfig,
    private readonly audit: AuthAuditService,
  ) {}

  // ── Discovery ───────────────────────────────────────────────────────

  @Public()
  @Get(MCP_WELL_KNOWN_PATHS[0])
  protectedResource(@Res() res: Response): void {
    this.sendMetadata(res, this.protectedResourceMetadata());
  }

  @Public()
  @Get(MCP_WELL_KNOWN_PATHS[1])
  protectedResourceForMcp(@Res() res: Response): void {
    this.sendMetadata(res, this.protectedResourceMetadata());
  }

  @Public()
  @Get(MCP_WELL_KNOWN_PATHS[2])
  authorizationServer(@Res() res: Response): void {
    this.sendMetadata(res, {
      issuer: this.cfg.issuer,
      authorization_endpoint: this.cfg.oauthUrl('authorize'),
      token_endpoint: this.cfg.oauthUrl('token'),
      registration_endpoint: this.cfg.oauthUrl('register'),
      revocation_endpoint: this.cfg.oauthUrl('revoke'),
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: AUTH_METHODS,
      revocation_endpoint_auth_methods_supported: AUTH_METHODS,
      scopes_supported: [MCP_SCOPE, MCP_WRITE_SCOPE],
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${this.cfg.baseUrl}/`,
    });
  }

  private protectedResourceMetadata() {
    return {
      resource: this.cfg.resource,
      authorization_servers: [this.cfg.issuer],
      scopes_supported: [MCP_SCOPE, MCP_WRITE_SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Omni Core',
    };
  }

  private sendMetadata(res: Response, body: Record<string, unknown>): void {
    res
      .status(HttpStatus.OK)
      .setHeader('Cache-Control', 'public, max-age=300')
      .setHeader('Access-Control-Allow-Origin', '*')
      .json(body);
  }

  // ── Registration ────────────────────────────────────────────────────

  @Public()
  @Post('mcp/oauth/register')
  async register(@Req() req: Request, @Res() res: Response): Promise<void> {
    try {
      const client = await this.oauth.registerClient(req.body);
      res
        .status(HttpStatus.CREATED)
        .setHeader('Cache-Control', 'no-store')
        .json(client);
    } catch (e) {
      if (e instanceof OAuthError) return sendOAuthError(res, e);
      throw e;
    }
  }

  // ── Authorization ───────────────────────────────────────────────────

  @Public()
  @Get('mcp/oauth/authorize')
  async authorizePage(
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const params = req.query as Record<string, unknown>;
    const checked = await this.oauth.validateAuthorizeRequest(params);
    if (!checked.ok && checked.fatal) {
      return this.sendPage(
        res,
        HttpStatus.BAD_REQUEST,
        renderErrorPage(checked.message),
      );
    }
    if (!checked.ok) {
      return res.redirect(
        HttpStatus.FOUND,
        this.oauth.buildRedirect(checked.redirectUri, {
          error: checked.error.error,
          error_description: checked.error.description,
          state: checked.state,
        }),
      );
    }
    this.sendPage(
      res,
      HttpStatus.OK,
      this.consentPage(params, checked.request),
    );
  }

  @Public()
  @Post('mcp/oauth/authorize')
  async authorizeSubmit(
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const checked = await this.oauth.validateAuthorizeRequest(body);
    if (!checked.ok && checked.fatal) {
      return this.sendPage(
        res,
        HttpStatus.BAD_REQUEST,
        renderErrorPage(checked.message),
      );
    }
    if (!checked.ok) {
      return res.redirect(
        HttpStatus.FOUND,
        this.oauth.buildRedirect(checked.redirectUri, {
          error: checked.error.error,
          error_description: checked.error.description,
          state: checked.state,
        }),
      );
    }
    const request = checked.request;

    if (body.decision !== 'approve') {
      return res.redirect(
        HttpStatus.FOUND,
        this.oauth.buildRedirect(request.redirectUri, {
          error: 'access_denied',
          error_description: 'The user declined the connection',
          state: request.state,
        }),
      );
    }

    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const user = await this.oauth.authenticateUser(email, password);
    if (!user) {
      await this.audit.log('mcp.connect_login_failed', {
        metadata: {
          email: email.toLowerCase(),
          clientId: request.client.clientId,
        },
        req,
      });
      return this.sendPage(
        res,
        HttpStatus.UNAUTHORIZED,
        this.consentPage(body, request, email, 'Incorrect email or password.'),
      );
    }
    if (user.passwordChangeRequired) {
      return this.sendPage(
        res,
        HttpStatus.FORBIDDEN,
        this.consentPage(
          body,
          request,
          email,
          'You must change your password in Omni Core before connecting an AI assistant.',
        ),
      );
    }
    if (!(await this.oauth.userCanConnect(user.id))) {
      await this.audit.log('mcp.connect_denied', {
        actorId: user.id,
        metadata: {
          clientId: request.client.clientId,
          reason: 'missing mcp.connect',
        },
        req,
      });
      return this.sendPage(
        res,
        HttpStatus.FORBIDDEN,
        this.consentPage(
          body,
          request,
          email,
          'Your Omni Core role does not allow connecting AI assistants. Ask an administrator for the "Connect AI assistants" permission.',
        ),
      );
    }

    // The consent checkbox, not the client's scope parameter, decides
    // whether this connection may make changes.
    // Granted only to users whose role has mcp.write; others get read-only.
    const allowChanges =
      body.allow_changes === '1' && (await this.oauth.userCanWrite(user.id));
    request.scope = allowChanges
      ? `${MCP_SCOPE} ${MCP_WRITE_SCOPE}`
      : MCP_SCOPE;
    const code = await this.oauth.issueCode(request, user.id);
    await this.audit.log('mcp.connect_approved', {
      actorId: user.id,
      entityType: 'mcp_oauth_client',
      entityId: request.client.id,
      metadata: {
        clientId: request.client.clientId,
        clientName: request.client.clientName,
        redirectHost: new URL(request.redirectUri).host,
        scope: request.scope,
      },
      req,
    });
    res.redirect(
      HttpStatus.FOUND,
      this.oauth.buildRedirect(request.redirectUri, {
        code,
        state: request.state,
      }),
    );
  }

  private consentPage(
    params: Record<string, unknown>,
    request: { client: { clientName: string }; redirectUri: string },
    email?: string,
    error?: string,
  ): string {
    const hidden: Record<string, string | null> = {};
    for (const key of AUTHORIZE_PARAMS) {
      const value = params[key];
      hidden[key] = typeof value === 'string' ? value : null;
    }
    return renderConsentPage({
      actionUrl: '/api/mcp/oauth/authorize',
      clientName: request.client.clientName,
      redirectHost: new URL(request.redirectUri).host,
      hidden,
      email,
      error,
      allowChanges: params.allow_changes === '1',
    });
  }

  private sendPage(res: Response, status: number, html: string): void {
    res.status(status);
    for (const [k, v] of Object.entries(CONSENT_PAGE_HEADERS))
      res.setHeader(k, v);
    res.end(html);
  }

  // ── Token and revocation ────────────────────────────────────────────

  @Public()
  @Post('mcp/oauth/token')
  async token(@Req() req: Request, @Res() res: Response): Promise<void> {
    try {
      const tokens = await this.oauth.token(
        (req.body ?? {}) as Record<string, unknown>,
        clientCredentials(req),
      );
      res
        .status(HttpStatus.OK)
        .setHeader('Cache-Control', 'no-store')
        .setHeader('Pragma', 'no-cache')
        .json(tokens);
    } catch (e) {
      if (e instanceof OAuthError) return sendOAuthError(res, e);
      throw e;
    }
  }

  @Public()
  @Post('mcp/oauth/revoke')
  async revoke(@Req() req: Request, @Res() res: Response): Promise<void> {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      await this.oauth.revoke(
        typeof body.token === 'string' ? body.token : undefined,
        clientCredentials(req),
      );
      res.status(HttpStatus.OK).setHeader('Cache-Control', 'no-store').end();
    } catch (e) {
      if (e instanceof OAuthError) return sendOAuthError(res, e);
      throw e;
    }
  }
}
