import { Agent as HttpsAgent, type AgentOptions } from 'https';
import { isIP, type Socket } from 'net';

/** Set on a pooled socket once its DNS lookup has finished. */
const LOOKED_UP = Symbol('s3PoolLookedUp');

type TrackedSocket = Socket & { [LOOKED_UP]?: boolean };

/**
 * https.Agent for the S3 clients that remembers which sockets are still
 * waiting on DNS. A socket in that state takes a pool slot but has no TCP
 * socket yet, so `ss` cannot see it. On 2026-12-07 and 2026-12-08 the pool
 * acted full while only a few TCP sockets to S3 existed. These stats show
 * where the slots went the next time it happens (docs/decisions.md 2026-12-08).
 */
export class TrackedHttpsAgent extends HttpsAgent {
  constructor(options: AgentOptions) {
    super(options);
  }

  createConnection(
    ...args: Parameters<HttpsAgent['createConnection']>
  ): ReturnType<HttpsAgent['createConnection']> {
    const socket = super.createConnection(...args) as TrackedSocket | undefined;
    const host = (args[0] as { host?: string } | undefined)?.host ?? '';
    if (socket && isIP(host)) {
      socket[LOOKED_UP] = true; // no lookup for a literal IP, so no event
    } else {
      socket?.once('lookup', () => {
        socket[LOOKED_UP] = true;
      });
    }
    return socket as ReturnType<HttpsAgent['createConnection']>;
  }
}

export interface S3PoolStats {
  maxSockets: number;
  /** Sockets the pool counts against maxSockets (in use or still opening). */
  inUse: number;
  /** In-use sockets whose TCP connect has not finished. */
  connecting: number;
  /** Connecting sockets that have not finished their DNS lookup yet. */
  waitingForDns: number;
  /** Idle keep-alive sockets ready for reuse. */
  free: number;
  /** Requests waiting for a slot. */
  queued: number;
}

const count = (lists: NodeJS.ReadOnlyDict<unknown[]> | undefined): number =>
  Object.values(lists ?? {}).reduce((n, list) => n + (list?.length ?? 0), 0);

export function s3PoolStats(agent: HttpsAgent): S3PoolStats {
  let connecting = 0;
  let waitingForDns = 0;
  for (const list of Object.values(agent.sockets ?? {})) {
    for (const socket of (list ?? []) as TrackedSocket[]) {
      if (!socket.connecting) continue;
      connecting++;
      if (!socket[LOOKED_UP]) waitingForDns++;
    }
  }
  return {
    maxSockets: agent.maxSockets,
    inUse: count(agent.sockets),
    connecting,
    waitingForDns,
    free: count(agent.freeSockets),
    queued: count(agent.requests),
  };
}

/** True when the pool is worth a log line: anything queued or mostly used. */
export function s3PoolUnderPressure(stats: S3PoolStats): boolean {
  return stats.queued > 0 || stats.inUse >= stats.maxSockets * 0.8;
}
