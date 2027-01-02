import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { signedInUserId } from './rate-limit.js';

/**
 * Rate-limit by signed-in user id when there is one; fall back to client IP.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, unknown>): Promise<string> {
    const request = req as unknown as Request;
    const userId = signedInUserId(request);
    if (userId) {
      return Promise.resolve(`user:${userId}`);
    }
    const ip =
      (request.headers['x-forwarded-for'] as string | undefined)
        ?.split(',')[0]
        ?.trim() ||
      request.ip ||
      'unknown';
    return Promise.resolve(ip);
  }
}
