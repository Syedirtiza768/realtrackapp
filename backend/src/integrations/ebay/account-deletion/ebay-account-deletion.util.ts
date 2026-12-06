import {
  createHash,
  createPublicKey,
  createVerify,
  KeyObject,
} from 'node:crypto';

/**
 * Pure helpers for eBay Marketplace Account Deletion notifications.
 *
 * Source: https://developer.ebay.com/marketplace-account-deletion and eBay's
 * event-notification-nodejs-sdk (lib/validator.js), read 2026-12-06.
 */

export const ACCOUNT_DELETION_TOPIC = 'MARKETPLACE_ACCOUNT_DELETION';

/** Endpoint registered in the eBay developer portal (must match byte for byte). */
export const DEFAULT_ACCOUNT_DELETION_ENDPOINT =
  'https://app.omnicoreholding.com/api/ebay/account-deletion';

/** Feature flag that gates any erasure work. Seeded off. */
export const ACCOUNT_DELETION_ERASURE_FLAG = 'ebay_account_deletion_erasure';

/** eBay accepts 32-80 characters of letters, digits, underscore and hyphen. */
const VERIFICATION_TOKEN_RE = /^[A-Za-z0-9_-]{32,80}$/;

export function isValidVerificationToken(token: string | undefined): boolean {
  return typeof token === 'string' && VERIFICATION_TOKEN_RE.test(token);
}

/**
 * SHA-256 over challengeCode + verificationToken + endpoint (UTF-8, in that
 * order), as lowercase hex. The order is mandated by eBay.
 */
export function computeChallengeResponse(
  challengeCode: string,
  verificationToken: string,
  endpoint: string,
): string {
  return createHash('sha256')
    .update(challengeCode, 'utf8')
    .update(verificationToken, 'utf8')
    .update(endpoint, 'utf8')
    .digest('hex');
}

export interface EbaySignatureHeader {
  alg?: string;
  kid: string;
  signature: string;
  digest?: string;
}

/** eBay public key ids are UUID-like; anything else is not worth a lookup. */
const KID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The x-ebay-signature header is base64 of a JSON object
 * `{ alg, kid, signature, digest }`. Returns null when it is missing or
 * malformed.
 */
export function decodeSignatureHeader(
  header: string | string[] | undefined,
): EbaySignatureHeader | null {
  if (typeof header !== 'string' || !header.trim()) return null;
  try {
    const decoded = JSON.parse(
      Buffer.from(header.trim(), 'base64').toString('utf8'),
    ) as Record<string, unknown>;
    if (!decoded || typeof decoded !== 'object') return null;
    const { kid, signature, alg, digest } = decoded;
    if (typeof kid !== 'string' || !KID_RE.test(kid)) return null;
    if (typeof signature !== 'string' || !signature) return null;
    return {
      kid,
      signature,
      alg: typeof alg === 'string' ? alg : undefined,
      digest: typeof digest === 'string' ? digest : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * eBay's getPublicKey returns a PEM with no line breaks between the markers
 * and the base64 body. Decode the body to DER instead of relying on the PEM
 * parser's tolerance for that.
 */
export function parseEbayPublicKey(key: string): KeyObject {
  const body = key
    .replace(/-----BEGIN PUBLIC KEY-----/, '')
    .replace(/-----END PUBLIC KEY-----/, '')
    .replace(/\s+/g, '');
  if (!body) throw new Error('empty public key');
  return createPublicKey({
    key: Buffer.from(body, 'base64'),
    format: 'der',
    type: 'spki',
  });
}

/** Map eBay's digest names to Node hash names. eBay currently uses SHA1. */
export function nodeDigestName(digest: string | undefined): string {
  const normalized = (digest ?? 'SHA1').replace(/-/g, '').toUpperCase();
  switch (normalized) {
    case 'SHA256':
      return 'sha256';
    case 'SHA384':
      return 'sha384';
    case 'SHA512':
      return 'sha512';
    default:
      return 'sha1';
  }
}

/**
 * Verify the ECDSA (DER-encoded) signature over the notification body.
 *
 * eBay's Node SDK verifies `JSON.stringify(parsedBody)`; the raw request
 * bytes are what eBay actually sent. Either matching proves the payload came
 * from eBay, so try the raw body first and the re-serialized body second.
 */
export function verifyNotificationSignature(
  payloads: Array<Buffer | string | undefined>,
  signatureB64: string,
  publicKey: KeyObject,
  digest: string | undefined,
): boolean {
  const algorithm = nodeDigestName(digest);
  for (const payload of payloads) {
    if (payload === undefined || payload.length === 0) continue;
    try {
      const verifier = createVerify(algorithm);
      verifier.update(payload);
      verifier.end();
      if (verifier.verify(publicKey, signatureB64, 'base64')) return true;
    } catch {
      // Malformed signature or key: treat as not verified.
    }
  }
  return false;
}
