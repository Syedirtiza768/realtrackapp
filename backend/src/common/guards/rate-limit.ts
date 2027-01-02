import type { ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';

const jwt = new JwtService();

/**
 * The user id of a validly signed, unexpired Bearer token, or null.
 *
 * The throttler guard runs before JwtAuthGuard, so `request.user` is not set
 * yet. The signature is checked here so a forged token cannot open a new
 * rate-limit bucket. Revocation and account status stay with JwtAuthGuard.
 */
export function signedInUserId(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  try {
    const payload = jwt.verify<{ sub?: unknown }>(header.slice(7), {
      secret: process.env.JWT_SECRET || 'dev-secret-change-in-production',
    });
    return typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

/** Signed-in reads (GET/HEAD) get `signedInRead`; everything else `base`. */
function limit(base: number, signedInRead: number) {
  return (context: ExecutionContext): number => {
    const req = context.switchToHttp().getRequest<Request>();
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    return isRead && signedInUserId(req) ? signedInRead : base;
  };
}

/**
 * Limits per endpoint, per signed-in user (per client IP otherwise).
 * A route's own `@Throttle` limit still wins over these.
 */
export const THROTTLERS = [
  { name: 'short', ttl: 1_000, limit: limit(10, 30) },
  { name: 'medium', ttl: 60_000, limit: limit(100, 600) },
  { name: 'long', ttl: 3_600_000, limit: limit(1_000, 10_000) },
];
