import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  createHash,
  createSign,
  generateKeyPairSync,
  KeyObject,
  randomBytes,
} from 'node:crypto';
import { FeatureFlagService } from '../../../common/feature-flags/feature-flag.service.js';
import { EbayAccountDeletionRequest } from './ebay-account-deletion-request.entity.js';
import { EbayAccountDeletionController } from './ebay-account-deletion.controller.js';
import { EbayAccountDeletionService } from './ebay-account-deletion.service.js';
import {
  computeChallengeResponse,
  decodeSignatureHeader,
  DEFAULT_ACCOUNT_DELETION_ENDPOINT,
  parseEbayPublicKey,
} from './ebay-account-deletion.util.js';
import { EbayNotificationPublicKeyService } from './ebay-notification-public-key.service.js';

const TEST_PORT = Number(process.env.EBAY_DELETION_TEST_PORT ?? 4799);
const BASE = `http://127.0.0.1:${TEST_PORT}/api/ebay/account-deletion`;
const KID = '99345d3e-1a1c-4b0e-8c1e-test-kid';

/** 40 chars of [A-Za-z0-9_-], generated per run (a test value, not prod's). */
const TEST_TOKEN = randomBytes(30).toString('base64url');

/** Fake personal data: must never show up in logs. */
const PII = {
  username: 'pii_test_username_7f3a',
  userId: 'piiTestUserId9Q',
  eiasToken: 'nY+sHZ2PrBmdj6wVnY+sEZ2PrA2dj6wJTESTONLY==',
};

function notification(id: string, topic = 'MARKETPLACE_ACCOUNT_DELETION') {
  return {
    metadata: { topic, schemaVersion: '1.0', deprecated: false },
    notification: {
      notificationId: id,
      eventDate: '2026-12-06T10:00:00.000Z',
      publishDate: '2026-12-06T10:00:01.000Z',
      publishAttemptCount: 1,
      data: { ...PII },
    },
  };
}

/** eBay serves the PEM with no newlines between markers and body. */
function ebayStylePem(publicKey: KeyObject): string {
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return `-----BEGIN PUBLIC KEY-----${der.toString('base64')}-----END PUBLIC KEY-----`;
}

function signatureHeader(
  payload: string,
  privateKey: KeyObject,
  kid = KID,
): string {
  const signer = createSign('sha1');
  signer.update(payload);
  signer.end();
  const signature = signer.sign(privateKey, 'base64');
  return Buffer.from(
    JSON.stringify({ alg: 'ECDSA', kid, signature, digest: 'SHA1' }),
  ).toString('base64');
}

describe('eBay account deletion endpoint (HTTP on a test port)', () => {
  let app: INestApplication;
  const rows = new Map<string, unknown[]>();
  const logLines: string[] = [];
  const ebayKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const otherKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeyLookups: string[] = [];
  let keyServiceFails = false;
  let configuredToken: string | undefined = TEST_TOKEN;

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          logLines.push(String(message));
        });
    }

    const repo = {
      // Mimics INSERT ... ON CONFLICT (notification_id) DO NOTHING RETURNING id
      query: jest.fn((_sql: string, params: unknown[]) => {
        const id = params[0] as string;
        if (rows.has(id)) return Promise.resolve([]);
        rows.set(id, params);
        return Promise.resolve([{ id: `row-${rows.size}` }]);
      }),
      count: jest.fn(() => Promise.resolve(rows.size)),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [EbayAccountDeletionController],
      providers: [
        EbayAccountDeletionService,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'EBAY_VERIFICATION_TOKEN' ? configuredToken : undefined,
          },
        },
        {
          provide: getRepositoryToken(EbayAccountDeletionRequest),
          useValue: repo,
        },
        {
          provide: EbayNotificationPublicKeyService,
          useValue: {
            getKey: (kid: string) => {
              publicKeyLookups.push(kid);
              if (keyServiceFails)
                return Promise.reject(new Error('eBay unreachable'));
              return Promise.resolve({
                key: parseEbayPublicKey(ebayStylePem(ebayKeys.publicKey)),
                digest: 'SHA1',
              });
            },
          },
        },
        {
          provide: FeatureFlagService,
          useValue: { isEnabled: () => Promise.resolve(false) },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api');
    await app.listen(TEST_PORT, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    keyServiceFails = false;
    configuredToken = TEST_TOKEN;
  });

  it('GET answers the challenge with 200, application/json and the right hash', async () => {
    const challengeCode = 'a8628072-3d33-45ee-9004-bee86830a22d';
    const res = await fetch(
      `${BASE}?challenge_code=${encodeURIComponent(challengeCode)}`,
    );
    const bytes = Buffer.from(await res.arrayBuffer());

    // Independent calculation: one hash over the concatenated UTF-8 string.
    const expected = createHash('sha256')
      .update(
        Buffer.from(
          challengeCode + TEST_TOKEN + DEFAULT_ACCOUNT_DELETION_ENDPOINT,
          'utf8',
        ),
      )
      .digest('hex');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(bytes[0]).toBe(0x7b); // '{': no BOM, no leading whitespace
    expect(bytes.toString('utf8')).toBe(`{"challengeResponse":"${expected}"}`);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
    expect(
      computeChallengeResponse(
        challengeCode,
        TEST_TOKEN,
        DEFAULT_ACCOUNT_DELETION_ENDPOINT,
      ),
    ).toBe(expected);
    console.info(
      `[test] GET challenge: status=${res.status} content-type=${res.headers.get('content-type')} body=${bytes.toString('utf8')} independent=${expected}`,
    );
  });

  it('GET without challenge_code is a 400', async () => {
    const res = await fetch(BASE);
    expect(res.status).toBe(400);
  });

  it('GET fails closed (503) when the verification token is not configured', async () => {
    configuredToken = undefined;
    const res = await fetch(`${BASE}?challenge_code=abc`);
    expect(res.status).toBe(503);
  });

  it('POST without x-ebay-signature is rejected with 412 and stores nothing', async () => {
    const before = rows.size;
    const res = await fetch(BASE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(notification('unsigned-1')),
    });
    expect(res.status).toBe(412);
    expect(rows.size).toBe(before);
    console.info(`[test] unsigned POST: status=${res.status}`);
  });

  it('POST with a garbage signature header is rejected with 412', async () => {
    const res = await fetch(BASE, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ebay-signature': 'not-base64-json',
      },
      body: JSON.stringify(notification('garbage-1')),
    });
    expect(res.status).toBe(412);
  });

  it('POST signed by the wrong key is rejected with 412', async () => {
    const body = JSON.stringify(notification('wrong-key-1'));
    const res = await fetch(BASE, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ebay-signature': signatureHeader(body, otherKeys.privateKey),
      },
      body,
    });
    expect(res.status).toBe(412);
    expect(rows.has('wrong-key-1')).toBe(false);
  });

  it('POST whose body was altered after signing is rejected with 412', async () => {
    const signed = JSON.stringify(notification('tampered-1'));
    const sent = signed.replace(PII.userId, 'someoneElse');
    const res = await fetch(BASE, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ebay-signature': signatureHeader(signed, ebayKeys.privateKey),
      },
      body: sent,
    });
    expect(res.status).toBe(412);
  });

  it('valid notification is queued once; the duplicate is acknowledged but not stored again', async () => {
    const body = JSON.stringify(notification('dup-test-1'));
    const send = () =>
      fetch(BASE, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ebay-signature': signatureHeader(body, ebayKeys.privateKey),
        },
        body,
      });

    const first = await send();
    const second = await send();
    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
    const stored = [...rows.keys()].filter((k) => k === 'dup-test-1');
    expect(stored).toHaveLength(1);
    const params = rows.get('dup-test-1') as unknown[];
    expect(params[1]).toBe('MARKETPLACE_ACCOUNT_DELETION');
    expect(params[6]).toBe(PII.username);
    expect(params[7]).toBe(PII.userId);
    expect(params[8]).toBe(PII.eiasToken);
    expect(
      logLines.filter((l) => l.includes('notificationId=dup-test-1')),
    ).toEqual([
      expect.stringContaining('outcome=queued'),
      expect.stringContaining('outcome=duplicate'),
    ]);
    console.info(
      `[test] duplicate: first=${first.status} second=${second.status} rowsForId=${stored.length}`,
    );
  });

  it('accepts a signature over JSON.stringify(body) even when the raw body is formatted differently (SDK behaviour)', async () => {
    const payload = notification('reserialized-1');
    const pretty = JSON.stringify(payload, null, 2);
    const res = await fetch(BASE, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ebay-signature': signatureHeader(
          JSON.stringify(payload),
          ebayKeys.privateKey,
        ),
      },
      body: pretty,
    });
    expect(res.status).toBe(204);
    expect(rows.has('reserialized-1')).toBe(true);
  });

  it('other topics are acknowledged and not queued', async () => {
    const body = JSON.stringify(
      notification('other-topic-1', 'PRIORITY_LISTING_REVISION'),
    );
    const res = await fetch(BASE, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ebay-signature': signatureHeader(body, ebayKeys.privateKey),
      },
      body,
    });
    expect(res.status).toBe(204);
    expect(rows.has('other-topic-1')).toBe(false);
  });

  it('returns 500 (eBay retries) when the public key cannot be fetched', async () => {
    keyServiceFails = true;
    const body = JSON.stringify(notification('key-down-1'));
    const res = await fetch(BASE, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ebay-signature': signatureHeader(body, ebayKeys.privateKey),
      },
      body,
    });
    expect(res.status).toBe(500);
    expect(rows.has('key-down-1')).toBe(false);
  });

  it('never writes personal data or the verification token to the logs', () => {
    const all = logLines.join('\n');
    for (const value of [...Object.values(PII), TEST_TOKEN]) {
      expect(all).not.toContain(value);
    }
  });

  it('erasure stays off by default', async () => {
    const service = app.get(EbayAccountDeletionService);
    await expect(service.runPendingErasure()).resolves.toEqual({
      status: 'disabled',
      pending: rows.size,
    });
  });
});

describe('eBay account deletion helpers', () => {
  it('decodes the x-ebay-signature header and rejects odd key ids', () => {
    const ok = Buffer.from(
      JSON.stringify({
        alg: 'ECDSA',
        kid: 'abc-123',
        signature: 'c2ln',
        digest: 'SHA1',
      }),
    ).toString('base64');
    expect(decodeSignatureHeader(ok)).toEqual({
      alg: 'ECDSA',
      kid: 'abc-123',
      signature: 'c2ln',
      digest: 'SHA1',
    });
    const badKid = Buffer.from(
      JSON.stringify({ kid: '../../x', signature: 'c2ln' }),
    ).toString('base64');
    expect(decodeSignatureHeader(badKid)).toBeNull();
    expect(decodeSignatureHeader(undefined)).toBeNull();
    expect(decodeSignatureHeader(['a', 'b'])).toBeNull();
  });
});
