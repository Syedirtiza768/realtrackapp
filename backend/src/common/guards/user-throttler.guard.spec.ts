import express from 'express';
import type { Request } from 'express';
import request from 'supertest';
import {
  clientIp,
  DEFAULT_TRUST_PROXY,
  resolveTrustProxy,
} from '../http/client-ip';
import { UserThrottlerGuard } from './user-throttler.guard';

/** Exposes the protected getTracker; built without the Nest constructor. */
class TestGuard extends UserThrottlerGuard {
  track(req: unknown): Promise<string> {
    return this.getTracker(req as Record<string, unknown>);
  }
}
const guard = Object.create(TestGuard.prototype) as TestGuard;
const tracker = (req: unknown): Promise<string> => guard.track(req);

/**
 * A real Express app with the production `trust proxy` value. Supertest
 * connects over loopback, which stands in for host nginx / Docker's port
 * proxy (172.19.0.1 in production; also a trusted private address).
 */
function appEchoingTracker(trust: string | number | false) {
  const app = express();
  app.set('trust proxy', trust);
  app.get('/t', async (req: Request, res) => {
    res.json({ tracker: await tracker(req), ip: clientIp(req) });
  });
  return app;
}

describe('UserThrottlerGuard tracker', () => {
  const app = appEchoingTracker(DEFAULT_TRUST_PROXY);

  it('uses the address the trusted proxy appended, not the first X-Forwarded-For value', async () => {
    // Client sent "X-Forwarded-For: 6.6.6.6"; host nginx appended the real peer.
    const res = await request(app)
      .get('/t')
      .set('X-Forwarded-For', '6.6.6.6, 3.217.241.37');
    expect((res.body as { tracker: string }).tracker).toBe('3.217.241.37');
  });

  it('ignores spoofed private addresses left of the real client', async () => {
    const res = await request(app)
      .get('/t')
      .set('X-Forwarded-For', '10.0.0.1, 192.168.1.1, 3.217.241.37');
    expect((res.body as { tracker: string }).tracker).toBe('3.217.241.37');
  });

  it('walks back over trusted proxy hops (host nginx → frontend nginx → backend)', async () => {
    const res = await request(app)
      .get('/t')
      .set('X-Forwarded-For', '6.6.6.6, 3.217.241.37, 172.19.0.1');
    expect((res.body as { tracker: string }).tracker).toBe('3.217.241.37');
  });

  it('falls back to the socket address without X-Forwarded-For', async () => {
    const res = await request(app).get('/t');
    expect((res.body as { tracker: string }).tracker).toMatch(
      /^(::ffff:)?127\.0\.0\.1$|^::1$/,
    );
  });

  it('keeps the MCP action run bucket ("mcp-run:<user>" from 127.0.0.1)', async () => {
    const res = await request(app)
      .get('/t')
      .set('X-Forwarded-For', 'mcp-run:user-42');
    expect((res.body as { tracker: string }).tracker).toBe('mcp-run:user-42');
  });

  it('ignores X-Forwarded-For entirely when trust proxy is off', async () => {
    const res = await request(appEchoingTracker(false))
      .get('/t')
      .set('X-Forwarded-For', '6.6.6.6, 3.217.241.37');
    expect((res.body as { tracker: string }).tracker).toMatch(
      /127\.0\.0\.1|::1/,
    );
  });

  it('tracks authenticated requests by user id', async () => {
    await expect(
      tracker({ user: { id: 'u-1' }, ip: '3.217.241.37', headers: {} }),
    ).resolves.toBe('user:u-1');
  });
});

describe('resolveTrustProxy', () => {
  it('defaults to loopback + private ranges', () => {
    expect(resolveTrustProxy(undefined)).toBe(DEFAULT_TRUST_PROXY);
    expect(resolveTrustProxy('  ')).toBe(DEFAULT_TRUST_PROXY);
  });

  it('turns off, counts hops or passes addresses through', () => {
    expect(resolveTrustProxy('false')).toBe(false);
    expect(resolveTrustProxy('off')).toBe(false);
    expect(resolveTrustProxy('2')).toBe(2);
    expect(resolveTrustProxy('loopback, 172.19.0.0/16')).toBe(
      'loopback, 172.19.0.0/16',
    );
  });

  it('refuses "true" (would trust a client-chosen address) and warns', () => {
    const warn = jest.fn();
    expect(resolveTrustProxy('true', warn)).toBe(DEFAULT_TRUST_PROXY);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('TRUST_PROXY=true'),
    );
  });
});
