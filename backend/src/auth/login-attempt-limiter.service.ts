import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';

const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_WINDOW_SECONDS = 15 * 60;

/**
 * Counts one failure. When the count reaches the limit, sets the lock key for
 * a full window and drops the counter. Returns {failures, lockStarted}.
 *
 * KEYS[1] = failure counter, KEYS[2] = lock
 * ARGV[1] = window (ms), ARGV[2] = max failures
 */
const RECORD_FAILURE_LUA = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
if n >= tonumber(ARGV[2]) then
  local started = redis.call('SET', KEYS[2], '1', 'PX', ARGV[1], 'NX')
  redis.call('DEL', KEYS[1])
  if started then return {n, 1} end
end
return {n, 0}
`;

export type LoginLock =
  | { locked: false }
  | { locked: true; retryAfterSeconds: number };

export type FailureResult = {
  failures: number;
  /** True only for the failure that started the lock (one per window). */
  lockStarted: boolean;
  retryAfterSeconds: number;
};

/**
 * Failed-login lockout per client IP + email, kept in Redis so it holds
 * across restarts and backend instances.
 *
 * After LOGIN_MAX_FAILURES (default 5) failed logins from the same IP for the
 * same email within LOGIN_FAILURE_WINDOW_SECONDS (default 900), that pair is
 * locked for a full window: POST /api/auth/login answers 429 with Retry-After
 * and does not check the password. A successful login clears the counter.
 *
 * Added 2026-12-19 after the PartsBazar360 worker looped on a stale password
 * (~944 failed logins an hour for 3 days, under the global throttler limits).
 *
 * Redis errors fail open (logged): login keeps working without the lockout.
 */
@Injectable()
export class LoginAttemptLimiterService {
  private readonly logger = new Logger(LoginAttemptLimiterService.name);
  readonly maxFailures: number;
  readonly windowSeconds: number;

  constructor(
    @Inject(APP_REDIS) private readonly redis: Redis,
    config: ConfigService,
  ) {
    this.maxFailures = positiveInt(
      config.get<string>('LOGIN_MAX_FAILURES'),
      DEFAULT_MAX_FAILURES,
    );
    this.windowSeconds = positiveInt(
      config.get<string>('LOGIN_FAILURE_WINDOW_SECONDS'),
      DEFAULT_WINDOW_SECONDS,
    );
  }

  /** Whether this IP + email is locked, and for how long. */
  async check(ip: string | null, email: string): Promise<LoginLock> {
    try {
      const ttlMs = await this.redis.pttl(this.keys(ip, email).lock);
      // -2 = no key, -1 = no expiry (should not happen: treat as unlocked).
      if (ttlMs > 0) {
        return { locked: true, retryAfterSeconds: Math.ceil(ttlMs / 1000) };
      }
    } catch (err) {
      this.logger.warn(`Login lock check skipped: ${(err as Error).message}`);
    }
    return { locked: false };
  }

  /** Counts a failed login; may start the lock. */
  async recordFailure(
    ip: string | null,
    email: string,
  ): Promise<FailureResult> {
    const keys = this.keys(ip, email);
    try {
      const [failures, started] = (await this.redis.eval(
        RECORD_FAILURE_LUA,
        2,
        keys.failures,
        keys.lock,
        String(this.windowSeconds * 1000),
        String(this.maxFailures),
      )) as [number, number];
      return {
        failures: Number(failures),
        lockStarted: Number(started) === 1,
        retryAfterSeconds: this.windowSeconds,
      };
    } catch (err) {
      this.logger.warn(`Login failure not counted: ${(err as Error).message}`);
      return { failures: 0, lockStarted: false, retryAfterSeconds: 0 };
    }
  }

  /** Clears the counter after a successful login. */
  async clear(ip: string | null, email: string): Promise<void> {
    const keys = this.keys(ip, email);
    try {
      await this.redis.del(keys.failures, keys.lock);
    } catch (err) {
      this.logger.warn(`Login counter not cleared: ${(err as Error).message}`);
    }
  }

  /** Redis keys; the email is hashed so addresses are not stored in key names. */
  private keys(ip: string | null, email: string) {
    const id = createHash('sha256')
      .update(`${ip ?? 'unknown'}|${normalizeEmail(email)}`)
      .digest('hex')
      .slice(0, 32);
    return {
      failures: `auth:login-fail:${id}`,
      lock: `auth:login-lock:${id}`,
    };
  }
}

export function normalizeEmail(email: string | undefined | null): string {
  return (email ?? '').trim().toLowerCase();
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw?.trim());
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
