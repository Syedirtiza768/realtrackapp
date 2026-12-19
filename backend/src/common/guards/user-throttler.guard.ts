import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { clientIp } from '../http/client-ip.js';

/**
 * Rate-limit by authenticated user id when available; fall back to the
 * client IP as resolved by Express `trust proxy` (main.ts). The raw
 * X-Forwarded-For header is not read: its first value is client-controlled.
 *
 * Note: this guard is registered before JwtAuthGuard (app.module.ts), so for
 * ordinary API requests `request.user` is not set yet and the tracker is the
 * client IP. In-process MCP calls arrive from 127.0.0.1 with their caller's
 * address (or "mcp-run:<userId>") in X-Forwarded-For; 127.0.0.1 is a trusted
 * proxy, so that value becomes `req.ip` and keeps its own bucket.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, unknown>): Promise<string> {
    const request = req as unknown as Request & { user?: { id?: string } };
    const userId = request.user?.id;
    if (userId) {
      return Promise.resolve(`user:${userId}`);
    }
    return Promise.resolve(clientIp(request) ?? 'unknown');
  }
}
