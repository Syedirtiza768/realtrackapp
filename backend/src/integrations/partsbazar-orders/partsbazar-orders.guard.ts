import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

const sha = (value: string) => createHash('sha256').update(value).digest();

/**
 * Shared secret for orders sent by PartsBazar360 (`x-api-key` =
 * PARTSBAZAR360_ORDERS_API_KEY). Opens nothing while the variable is unset or
 * shorter than 32 characters.
 */
@Injectable()
export class PartsbazarOrdersGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = (
      this.config.get<string>('PARTSBAZAR360_ORDERS_API_KEY') ?? ''
    ).trim();
    const header = context.switchToHttp().getRequest<Request>().headers[
      'x-api-key'
    ];
    const given = typeof header === 'string' ? header : '';
    if (expected.length < 32 || !timingSafeEqual(sha(expected), sha(given)))
      throw new UnauthorizedException();
    return true;
  }
}
