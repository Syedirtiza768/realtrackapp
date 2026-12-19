import type { Request } from 'express';

/**
 * Proxies Express trusts by default: loopback, link-local and private
 * (RFC 1918 / ULA) addresses. In production the host nginx appends the real
 * client to X-Forwarded-For and reaches the backend through Docker's port
 * proxy (socket address = the compose network gateway, e.g. 172.19.0.1);
 * the frontend container's nginx and in-process MCP calls (127.0.0.1) are
 * private too. Express walks X-Forwarded-For from the right and stops at the
 * first untrusted address, so values a client puts in the header itself
 * (which sit to the left of the address nginx appended) are never used.
 */
export const DEFAULT_TRUST_PROXY = 'loopback, linklocal, uniquelocal';

/**
 * Value for `app.set('trust proxy', …)` from the TRUST_PROXY env var.
 * - unset / empty → DEFAULT_TRUST_PROXY
 * - "false" / "0" / "off" / "none" → false (use the socket address only)
 * - a whole number → that many proxy hops
 * - anything else → passed through (comma-separated addresses, CIDRs or
 *   Express names such as "loopback").
 * "true" (trust every hop) is ignored with a warning and the default is
 * used: it would let a client pick its own address with X-Forwarded-For.
 */
export function resolveTrustProxy(
  raw: string | undefined,
  warn: (message: string) => void = () => undefined,
): string | number | false {
  const value = raw?.trim();
  if (!value) return DEFAULT_TRUST_PROXY;
  const lower = value.toLowerCase();
  if (['false', '0', 'off', 'none'].includes(lower)) return false;
  if (lower === 'true') {
    warn(
      `TRUST_PROXY=true would trust a client-supplied X-Forwarded-For; using "${DEFAULT_TRUST_PROXY}" instead`,
    );
    return DEFAULT_TRUST_PROXY;
  }
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

/**
 * The client address as resolved by Express `trust proxy` (see main.ts).
 * Never read X-Forwarded-For directly: its first value is whatever the
 * client sent.
 */
export function clientIp(
  req: Pick<Request, 'ip' | 'socket'> | undefined,
): string | null {
  if (!req) return null;
  return req.ip || req.socket?.remoteAddress || null;
}
