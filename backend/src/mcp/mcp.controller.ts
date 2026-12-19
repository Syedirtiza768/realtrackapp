import {
  Controller,
  Delete,
  Get,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { McpOAuthService } from './mcp-oauth.service.js';
import {
  McpServerService,
  type JsonRpcResponse,
} from './mcp-server.service.js';
import { hasWriteScope, McpConfig, MCP_SCOPE } from './mcp.config.js';
import { clientIp } from '../common/http/client-ip.js';

/**
 * The MCP endpoint: POST https://<host>/api/mcp (Streamable HTTP).
 *
 * Public to the JWT guard because it takes its own OAuth bearer tokens
 * (issued by McpOAuthController), never the web app's JWTs. Not throttled
 * here: every tool call is a request to the regular API, which is.
 */
@ApiExcludeController()
@Controller('mcp')
export class McpController {
  constructor(
    private readonly oauth: McpOAuthService,
    private readonly server: McpServerService,
    private readonly cfg: McpConfig,
  ) {}

  @Public()
  @SkipThrottle({ short: true, medium: true, long: true })
  @Post()
  async post(@Req() req: Request, @Res() res: Response): Promise<void> {
    const header = req.headers.authorization ?? '';
    const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    const auth = bearer
      ? await this.oauth.authenticateAccessToken(bearer)
      : null;
    if (!auth) {
      const challenge = [
        `Bearer resource_metadata="${this.cfg.resourceMetadataUrl}"`,
        `scope="${MCP_SCOPE}"`,
        ...(bearer
          ? [
              'error="invalid_token"',
              'error_description="The access token is invalid or expired"',
            ]
          : []),
      ].join(', ');
      res
        .status(HttpStatus.UNAUTHORIZED)
        .setHeader('WWW-Authenticate', challenge)
        .setHeader('Cache-Control', 'no-store')
        .json({
          error: bearer ? 'invalid_token' : 'unauthorized',
          error_description: bearer
            ? 'The access token is invalid, expired or revoked, or the account may no longer connect AI assistants.'
            : 'Sign in through the Omni Core connector to use this server.',
        });
      return;
    }

    const ctx = {
      user: auth.user,
      permissions: auth.permissions,
      canWrite: hasWriteScope(auth.token.scope),
      clientId: auth.token.clientId,
      // The caller's address as resolved by `trust proxy` (main.ts), not the
      // raw header, so in-process API calls carry no client-chosen values.
      forwardedFor: clientIp(req) ?? undefined,
    };
    const body: unknown = req.body;
    let reply: JsonRpcResponse | JsonRpcResponse[] | null;
    if (Array.isArray(body)) {
      // JSON-RPC batches (protocol 2025-03-26).
      const replies = (
        await Promise.all(body.map((m) => this.server.handle(m, ctx)))
      ).filter((r): r is JsonRpcResponse => r !== null);
      reply =
        body.length === 0
          ? {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Empty batch' },
            }
          : replies.length
            ? replies
            : null;
    } else {
      reply = await this.server.handle(body, ctx);
    }

    res.setHeader('Cache-Control', 'no-store');
    if (reply === null) {
      res.status(HttpStatus.ACCEPTED).end();
      return;
    }
    res.status(HttpStatus.OK).json(reply);
  }

  /** No server-initiated SSE stream: the spec answer is 405. */
  @Public()
  @Get()
  get(@Res() res: Response): void {
    res.status(HttpStatus.METHOD_NOT_ALLOWED).setHeader('Allow', 'POST').end();
  }

  /** Stateless server: there is no session to delete. */
  @Public()
  @Delete()
  remove(@Res() res: Response): void {
    res.status(HttpStatus.METHOD_NOT_ALLOWED).setHeader('Allow', 'POST').end();
  }
}
