import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { APP_REDIS } from '../common/redis/app-redis.constants';
import { DEFAULT_TRUST_PROXY } from '../common/http/client-ip';
import { RbacService } from '../rbac/rbac.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthAuditService } from './auth-audit.service';
import { AuthSessionService } from './auth-session.service';
import { User } from './entities/user.entity';
import { LoginAttemptLimiterService } from './login-attempt-limiter.service';
import { UserOrganizationService } from './user-organization.service';

/**
 * In-memory stand-in for the three Redis calls the limiter makes. `eval`
 * mirrors RECORD_FAILURE_LUA step by step (INCR, PEXPIRE on first, SET NX PX
 * + DEL at the limit).
 */
class FakeRedis {
  now = 1_000_000;
  private store = new Map<
    string,
    { value: number; expiresAt: number | null }
  >();

  private live(key: string) {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= this.now) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  pttl(key: string): Promise<number> {
    const entry = this.live(key);
    if (!entry) return Promise.resolve(-2);
    if (entry.expiresAt === null) return Promise.resolve(-1);
    return Promise.resolve(entry.expiresAt - this.now);
  }

  eval(
    _script: string,
    _numKeys: number,
    counterKey: string,
    lockKey: string,
    windowMs: string,
    max: string,
  ): Promise<[number, number]> {
    const counter = this.live(counterKey) ?? { value: 0, expiresAt: null };
    counter.value += 1;
    this.store.set(counterKey, counter);
    const n = counter.value;
    if (n === 1) counter.expiresAt = this.now + Number(windowMs);
    if (n >= Number(max)) {
      const started = !this.live(lockKey);
      if (started) {
        this.store.set(lockKey, {
          value: 1,
          expiresAt: this.now + Number(windowMs),
        });
      }
      this.store.delete(counterKey);
      if (started) return Promise.resolve([n, 1]);
    }
    return Promise.resolve([n, 0]);
  }

  del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) if (this.store.delete(key)) removed += 1;
    return Promise.resolve(removed);
  }

  keyCount(): number {
    return this.store.size;
  }
}

describe('POST /api/auth/login failed-login lockout', () => {
  let app: INestApplication;
  let redis: FakeRedis;
  let user: User;
  const password = 'correct-test-password';
  const audit = jest.fn().mockResolvedValue(undefined);
  const findOne = jest.fn();

  const login = (body: { email: string; password: string }, xff?: string) => {
    const req = request(
      app.getHttpServer() as Parameters<typeof request>[0],
    ).post('/api/auth/login');
    if (xff) req.set('X-Forwarded-For', xff);
    return req.send(body);
  };
  const wrong = (xff = '203.0.113.7', email = user.email) =>
    login({ email, password: 'wrong-password' }, xff);
  const right = (xff = '203.0.113.7') =>
    login({ email: user.email, password }, xff);
  type AuditCall = [string, { metadata: Record<string, unknown> }];
  const auditCalls = () => audit.mock.calls as AuditCall[];
  const auditActions = () => auditCalls().map(([action]) => action);
  type LoginBody = {
    message?: string;
    retryAfterSeconds?: number;
    accessToken?: string;
  };
  const body = (res: { body: unknown }) => res.body as LoginBody;

  beforeAll(async () => {
    user = Object.assign(new User(), {
      id: 'user-1',
      email: 'worker@example.test',
      role: 'user',
      active: true,
      passwordHash: await bcrypt.hash(password, 4),
      passwordChangeRequired: false,
    });
    findOne.mockImplementation(({ where }: { where: Partial<User> }) =>
      Promise.resolve(where.email === user.email ? { ...user } : null),
    );
    redis = new FakeRedis();
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: 'login-lockout-test-key' })],
      controllers: [AuthController],
      providers: [
        AuthService,
        LoginAttemptLimiterService,
        { provide: APP_REDIS, useValue: redis },
        {
          provide: getRepositoryToken(User),
          useValue: { findOne, update: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: ConfigService,
          useValue: { get: () => undefined },
        },
        { provide: UserOrganizationService, useValue: {} },
        { provide: AuthAuditService, useValue: { log: audit } },
        { provide: AuthSessionService, useValue: {} },
        { provide: RbacService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    (app as NestExpressApplication).set('trust proxy', DEFAULT_TRUST_PROXY);
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    // A fresh store per test: drop every key the previous test made.
    redis = Object.assign(redis, new FakeRedis());
    jest.clearAllMocks();
  });

  it('locks the IP + email after 5 failures and refuses with 429 + Retry-After', async () => {
    for (let i = 0; i < 5; i += 1) {
      await wrong().expect(401);
    }

    const refused = await wrong().expect(429);
    expect(refused.headers['retry-after']).toBe('900');
    expect(body(refused).message).toBe(
      'Too many failed sign-in attempts. Try again in 15 minutes.',
    );
    expect(body(refused).retryAfterSeconds).toBe(900);

    // The right password is refused too while locked, without a password check.
    findOne.mockClear();
    await right().expect(429);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('writes one audit row per failure and none for refused requests', async () => {
    for (let i = 0; i < 5; i += 1) await wrong();
    for (let i = 0; i < 20; i += 1) await wrong().expect(429);

    expect(auditActions()).toEqual(Array(5).fill('auth.login_failed'));
    const last = auditCalls()[4][1];
    expect(last.metadata).toEqual({
      email: user.email,
      lockout: true,
      failures: 5,
      lockedForSeconds: 900,
    });
    const first = auditCalls()[0][1];
    expect(first.metadata).toEqual({ email: user.email });
  });

  it('counts down Retry-After and lets the pair in again after the window', async () => {
    for (let i = 0; i < 5; i += 1) await wrong();

    redis.now += 10 * 60 * 1000;
    const refused = await right().expect(429);
    expect(refused.headers['retry-after']).toBe('300');
    expect(body(refused).message).toBe(
      'Too many failed sign-in attempts. Try again in 5 minutes.',
    );

    redis.now += 5 * 60 * 1000;
    const ok = await right().expect(201);
    expect(body(ok).accessToken).toEqual(expect.any(String));
  });

  it('clears the counter on a successful login', async () => {
    for (let i = 0; i < 4; i += 1) await wrong().expect(401);
    await right().expect(201);
    expect(redis.keyCount()).toBe(0);
    for (let i = 0; i < 4; i += 1) await wrong().expect(401);
    await right().expect(201);
  });

  it('does not lock other IPs or other emails', async () => {
    for (let i = 0; i < 5; i += 1) await wrong('203.0.113.7');
    await wrong('203.0.113.7').expect(429);

    await right('198.51.100.9').expect(201);
    await wrong('203.0.113.7', 'someone-else@example.test').expect(401);
  });

  it('keys on the address nginx appended, not a client-supplied X-Forwarded-For', async () => {
    // Host nginx appends $remote_addr, so a spoofing client sends
    // "<anything>, <real ip>". Changing the first value must not reset the lock.
    for (let i = 0; i < 5; i += 1) {
      await wrong(`10.9.8.${i}, 192.0.2.${i}, 203.0.113.7`);
    }
    await wrong('6.6.6.6, 203.0.113.7').expect(429);
    await right('1.2.3.4, 203.0.113.7').expect(429);
  });

  it('lets the request through when Redis fails (fail open)', async () => {
    const pttl = jest.spyOn(redis, 'pttl').mockRejectedValue(new Error('down'));
    const evalSpy = jest
      .spyOn(redis, 'eval')
      .mockRejectedValue(new Error('down'));
    try {
      await wrong().expect(401);
      await right().expect(201);
    } finally {
      pttl.mockRestore();
      evalSpy.mockRestore();
    }
  });
});
