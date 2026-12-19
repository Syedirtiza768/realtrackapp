import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { InjectRepository } from '@nestjs/typeorm';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { AuthSessionService } from './auth-session.service.js';

interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  jti?: string;
}

/**
 * Tokens are read from the Authorization Bearer header only. The one route that
 * also accepted `?token=` (the Motors progress EventSource stream) was removed
 * with the Motors Intelligence module on 2026-12-19, so a token in a URL is
 * never accepted.
 */
export const fromAuthHeaderOrQueryParam = (req: Request): string | null =>
  ExtractJwt.fromAuthHeaderAsBearerToken()(req);

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    private readonly sessions: AuthSessionService,
  ) {
    const secret = config.get<string>(
      'JWT_SECRET',
      'dev-secret-change-in-production',
    );
    super({
      jwtFromRequest: fromAuthHeaderOrQueryParam,
      ignoreExpiration: false,
      secretOrKey: secret,
    });
  }

  async validate(payload: JwtPayload): Promise<User> {
    await this.sessions.assertNotRevoked(payload.jti);
    const user = await this.userRepo.findOne({
      where: { id: payload.sub, active: true },
    });
    if (!user) throw new UnauthorizedException('User not found or inactive');
    return user;
  }
}
