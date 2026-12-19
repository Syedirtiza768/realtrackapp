import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { AuditLog } from '../dashboard/entities/audit-log.entity.js';
import { clientIp } from '../common/http/client-ip.js';

@Injectable()
export class AuthAuditService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditRepo: Repository<AuditLog>,
  ) {}

  async log(
    action: string,
    opts: {
      actorId?: string | null;
      entityType?: string;
      entityId?: string;
      metadata?: Record<string, unknown>;
      req?: Request;
    },
  ): Promise<void> {
    // Resolved by Express `trust proxy`, not the client-controlled first
    // X-Forwarded-For value.
    const ip = clientIp(opts.req);
    const userAgent = (opts.req?.headers['user-agent'] as string) ?? null;

    await this.auditRepo.save(
      this.auditRepo.create({
        action,
        entityType: opts.entityType ?? 'auth',
        entityId:
          opts.entityId ??
          opts.actorId ??
          '00000000-0000-0000-0000-000000000000',
        actorId: opts.actorId ?? null,
        actorType: opts.actorId ? 'user' : 'system',
        metadata: {
          ...(opts.metadata ?? {}),
          ...(userAgent ? { userAgent } : {}),
        },
        ipAddress: ip,
      }),
    );
  }
}
