import { Controller, Get, INestApplication, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { THROTTLERS } from './rate-limit';
import { UserThrottlerGuard } from './user-throttler.guard';

@Controller()
class ProbeController {
  @Get('read')
  read() {
    return 'ok';
  }

  @Post('write')
  write() {
    return 'ok';
  }

  @Get('strict')
  @Throttle({ medium: { limit: 2, ttl: 60_000 } })
  strict() {
    return 'ok';
  }
}

const token = (sub: string, secret = 'test-secret') =>
  `Bearer ${new JwtService().sign({ sub }, { secret, expiresIn: 60 })}`;

describe('UserThrottlerGuard', () => {
  let app: INestApplication;
  const previousSecret = process.env.JWT_SECRET;

  beforeEach(async () => {
    process.env.JWT_SECRET = 'test-secret';
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLERS)],
      controllers: [ProbeController],
      providers: [{ provide: APP_GUARD, useClass: UserThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
  });

  afterEach(async () => {
    await app.close();
    process.env.JWT_SECRET = previousSecret;
  });

  /** Status codes of `count` requests sent one after another. */
  async function hit(
    method: 'get' | 'post',
    path: string,
    count: number,
    authorization?: string,
  ): Promise<number[]> {
    const statuses: number[] = [];
    for (let i = 0; i < count; i++) {
      const req = request(app.getHttpServer())[method](path);
      if (authorization) void req.set('Authorization', authorization);
      statuses.push((await req).status);
    }
    return statuses;
  }

  const allowed = (statuses: number[]) =>
    statuses.filter((s) => s !== 429).length;

  it('keeps the base limit for anonymous requests', async () => {
    expect(allowed(await hit('get', '/read', 12))).toBe(10);
  });

  it('gives signed-in reads the higher limit', async () => {
    expect(allowed(await hit('get', '/read', 32, token('a')))).toBe(30);
  });

  it('keeps the base limit for signed-in writes', async () => {
    expect(allowed(await hit('post', '/write', 12, token('a')))).toBe(10);
  });

  it('counts each signed-in user separately on one IP', async () => {
    await hit('post', '/write', 10, token('a'));
    expect(await hit('post', '/write', 1, token('a'))).toEqual([429]);
    expect(await hit('post', '/write', 1, token('b'))).toEqual([201]);
  });

  it('does not trust a token signed with another secret', async () => {
    await hit('get', '/read', 10, token('a', 'wrong'));
    expect(await hit('get', '/read', 1, token('b', 'wrong'))).toEqual([429]);
  });

  it("keeps a route's own limit", async () => {
    expect(allowed(await hit('get', '/strict', 4, token('a')))).toBe(2);
  });
});
