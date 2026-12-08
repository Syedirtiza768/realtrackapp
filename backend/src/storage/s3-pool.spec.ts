import { request } from 'https';
import { createServer, type Server, type Socket } from 'net';
import type { LookupFunction } from 'net';
import {
  TrackedHttpsAgent,
  s3PoolStats,
  s3PoolUnderPressure,
} from './s3-pool';

describe('TrackedHttpsAgent / s3PoolStats', () => {
  let server: Server;
  let port: number;
  const accepted: Socket[] = [];

  beforeAll(async () => {
    // Plain TCP listener: accepts the connect, never answers TLS. Enough to
    // move a socket from "waiting for DNS" to "connected".
    server = createServer((s) => {
      s.on('error', () => undefined);
      accepted.push(s);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    accepted.forEach((s) => s.destroy());
    await new Promise((r) => server.close(r));
  });

  it('counts a socket stuck in DNS as an in-use slot and queues the next request', async () => {
    // Lookups wait until released, like a busy libuv thread pool.
    const pending: Array<() => void> = [];
    const lookup = ((
      _h: string,
      o: { all?: boolean },
      cb: (...a: unknown[]) => void,
    ) => {
      pending.push(() =>
        o?.all
          ? cb(null, [{ address: '127.0.0.1', family: 4 }])
          : cb(null, '127.0.0.1', 4),
      );
    }) as unknown as LookupFunction;
    const agent = new TrackedHttpsAgent({
      keepAlive: true,
      maxSockets: 1,
      lookup,
    } as never);
    const open = (path: string) => {
      const req = request({ host: 's3.test', port, path, agent });
      req.on('error', () => undefined);
      req.end();
      return req;
    };

    const first = open('/a');
    const second = open('/b');
    await new Promise((r) => setImmediate(r));

    expect(s3PoolStats(agent)).toEqual({
      maxSockets: 1,
      inUse: 1,
      connecting: 1,
      waitingForDns: 1,
      free: 0,
      queued: 1,
    });
    expect(s3PoolUnderPressure(s3PoolStats(agent))).toBe(true);

    // DNS answers: the socket connects and no longer waits for DNS.
    const socket = first.socket!;
    pending.shift()!();
    await new Promise<void>((resolve) =>
      socket.connecting ? socket.once('connect', () => resolve()) : resolve(),
    );
    const after = s3PoolStats(agent);
    expect(after.waitingForDns).toBe(0);
    expect(after.connecting).toBe(0);

    first.destroy();
    second.destroy();
    agent.destroy();
  });

  it('does not report pressure for an idle pool', () => {
    const agent = new TrackedHttpsAgent({ keepAlive: true, maxSockets: 200 });
    const stats = s3PoolStats(agent);
    expect(stats).toEqual({
      maxSockets: 200,
      inUse: 0,
      connecting: 0,
      waitingForDns: 0,
      free: 0,
      queued: 0,
    });
    expect(s3PoolUnderPressure(stats)).toBe(false);
    agent.destroy();
  });
});
