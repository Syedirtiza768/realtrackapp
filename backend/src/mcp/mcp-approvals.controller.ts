import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthAuditService } from '../auth/auth-audit.service.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { McpActionRunner } from './mcp-action-runner.js';
import {
  ApprovalStateError,
  McpActionStore,
  type ActionRecord,
  type ApprovalRecord,
} from './mcp-action-store.js';
import { actionView } from './mcp-action-tools.js';
import {
  MCP_INTERNAL_CLAIM,
  MCP_WRITE_PERMISSION,
  McpConfig,
} from './mcp.config.js';

/**
 * Web-app routes behind /ai-approvals: the signed-in user reviews what an AI
 * assistant prepared and approves or rejects it. These are normal JWT routes
 * of the web app. Tokens that McpInternalApi mints for assistant tool calls
 * carry the `mcp` claim and are refused, so an assistant can prepare an
 * action but never approve one, whatever text it was shown.
 */
@ApiExcludeController()
@Controller('mcp/approvals')
@RequirePermissions(MCP_WRITE_PERMISSION)
export class McpApprovalsController {
  constructor(
    private readonly store: McpActionStore,
    private readonly runner: McpActionRunner,
    private readonly cfg: McpConfig,
    private readonly jwt: JwtService,
    private readonly audit: AuthAuditService,
  ) {}

  @Get()
  async list(@CurrentUser() user: User) {
    const [approvals, actions] = await Promise.all([
      this.store.listApprovals(user.id),
      this.store.listActions(user.id),
    ]);
    return {
      enabled: this.cfg.actionsEnabled,
      approvals: approvals.map(approvalView),
      actions: actions.map(actionView),
    };
  }

  @Get(':id')
  async detail(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const approval = await this.store.getApproval(id, user.id);
    if (!approval) throw new HttpException('Not found', 404);
    const action = approval.actionId
      ? await this.store.getAction(approval.actionId, user.id)
      : null;
    return {
      enabled: this.cfg.actionsEnabled,
      approval: approvalView(approval),
      action: action ? actionView(action) : null,
    };
  }

  @Post(':id/approve')
  @HttpCode(200)
  async approve(
    @Req() req: Request,
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('seenExpiresAt') seenExpiresAt?: string,
  ) {
    this.refuseAssistantToken(req);
    const decided = await this.decide(user, id, 'approved', req, seenExpiresAt);
    return approvalView(decided);
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(
    @Req() req: Request,
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    this.refuseAssistantToken(req);
    return approvalView(await this.decide(user, id, 'rejected', req));
  }

  @Post('actions/:id/cancel')
  @HttpCode(200)
  async cancel(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    try {
      return actionView(await this.runner.cancel(user.id, id));
    } catch (err) {
      throw toHttp(err);
    }
  }

  private async decide(
    user: User,
    id: string,
    decision: 'approved' | 'rejected',
    req: Request,
    seenExpiresAt?: string,
  ): Promise<ApprovalRecord> {
    try {
      const record = await this.store.decideApproval(
        id,
        user.id,
        decision,
        (approval) => this.runner.start(user.id, approval.plan),
        seenExpiresAt,
      );
      await this.audit.log(
        decision === 'approved' ? 'mcp.action_approved' : 'mcp.action_rejected',
        {
          actorId: user.id,
          entityType: 'mcp_action',
          entityId: record.actionId ?? record.id,
          metadata: {
            approvalId: record.id,
            clientId: record.clientName,
            kind: record.plan.kind,
            vertical: record.plan.vertical,
            title: record.plan.title,
            items: record.plan.previewTotal,
          },
          req,
        },
      );
      return record;
    } catch (err) {
      throw toHttp(err);
    }
  }

  /** Assistant-minted tokens (claim `mcp`) and the MCP client never approve. */
  private refuseAssistantToken(req: Request): void {
    const raw = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const payload = raw
      ? this.jwt.decode<Record<string, unknown> | null>(raw)
      : null;
    if (
      !payload ||
      payload[MCP_INTERNAL_CLAIM] === true ||
      req.headers['user-agent'] === 'omni-core-mcp'
    ) {
      throw new ForbiddenException(
        'Approve this in the Omni Core web app yourself; AI assistants cannot approve actions.',
      );
    }
  }
}

function toHttp(err: unknown): unknown {
  if (err instanceof ApprovalStateError) {
    return new HttpException(err.message, err.status);
  }
  return err;
}

function approvalView(a: ApprovalRecord) {
  return {
    id: a.id,
    status: a.status,
    title: a.plan.title,
    kind: a.plan.kind,
    vertical: a.plan.vertical,
    items: a.plan.previewTotal,
    summary: a.plan.summary,
    client: a.clientName,
    createdAt: a.createdAt,
    expiresAt: a.expiresAt,
    decidedAt: a.decidedAt,
    actionId: a.actionId,
  };
}

export type ApprovalView = ReturnType<typeof approvalView>;
export type { ActionRecord };
