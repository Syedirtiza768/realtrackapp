import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { User } from '../auth/entities/user.entity.js';
import { McpConfig } from './mcp.config.js';

/** A non-2xx answer from the Omni Core API, passed back to the model as a tool error. */
export class InternalApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type QueryValue = string | number | boolean | null | undefined;

const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Calls this backend's own REST API as a given user. Each request carries a
 * fresh two-minute JWT for that user, so the global guards, the RBAC
 * permissions, workspace and store scoping, and DTO validation all apply
 * exactly as they do for the web app. The token never leaves the process.
 */
@Injectable()
export class McpInternalApi {
  constructor(
    private readonly jwt: JwtService,
    private readonly cfg: McpConfig,
  ) {}

  async get(
    user: User,
    path: string,
    query: Record<string, QueryValue> = {},
    forwardedFor?: string,
  ): Promise<unknown> {
    const url = new URL(`${this.cfg.internalApiBase}${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
    const token = this.jwt.sign(
      { sub: user.id, email: user.email, role: user.role, jti: randomUUID() },
      { expiresIn: 120 },
    );
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': 'omni-core-mcp',
    };
    // Keeps the per-client rate limit on the original caller, not 127.0.0.1.
    if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;

    let res: Response;
    try {
      res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new InternalApiError(
        502,
        `Omni Core API request failed: ${(err as Error).message}`,
      );
    }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // Non-JSON body: keep the text for the error message.
    }
    if (!res.ok) {
      throw new InternalApiError(res.status, describeError(res.status, body));
    }
    return body;
  }
}

function describeError(status: number, body: unknown): string {
  const message =
    body && typeof body === 'object' && 'message' in body
      ? (body as { message: unknown }).message
      : body;
  const text = Array.isArray(message)
    ? message.join('; ')
    : typeof message === 'string'
      ? message
      : JSON.stringify(message);
  const hint =
    status === 403
      ? ' (your Omni Core account lacks the permission or workspace access for this)'
      : status === 429
        ? ' (rate limited; wait a minute and try again)'
        : '';
  return `Omni Core API returned ${status}: ${text.slice(0, 500)}${hint}`;
}
