import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { InjectRepository } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Repository } from 'typeorm';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { WATI_MODES, type WatiAssistantMode } from './entities/wati-account.entity.js';
import { WATI_LEAD_STAGES, WatiConversation } from './entities/wati-conversation.entity.js';
import { WatiMessage } from './entities/wati-message.entity.js';
import { WatiAccountsService } from './wati-accounts.service.js';
import { WatiAssistantService, withPriceReference } from './wati-assistant.service.js';
import { asksForPrice } from './wati.constants.js';
import { WatiConversationService } from './wati-conversation.service.js';

class WatiAccountUpdateDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(300) apiEndpoint?: string;
  /** Write-only; never returned. */
  @IsOptional() @IsString() @MinLength(20) @MaxLength(4000) apiToken?: string;
  @IsOptional() @IsIn(WATI_MODES) mode?: WatiAssistantMode;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(30, { each: true }) testNumbers?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsEmail({}, { each: true }) handoffEmails?: string[];
  @IsOptional() @IsString() @MaxLength(200) botOperatorEmail?: string | null;
  @IsOptional() @IsString() @MaxLength(120) businessName?: string;
  @IsOptional() @IsString() @MaxLength(300) partLinkTemplate?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(30) @Max(3600) maxSilenceSeconds?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(720) humanHoldHours?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) maxAiTurnsPerDay?: number;
  @IsOptional() @IsBoolean() answerAssignedChats?: boolean;
}

class WatiConversationListDto {
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsIn(['bot', 'human']) status?: 'bot' | 'human';
  @IsOptional() @IsIn(WATI_LEAD_STAGES) stage?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
}

class WatiSimulateDto {
  /** Customer messages, oldest first. */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(2000, { each: true })
  messages!: string[];
  /** Use this account's business name and part link; optional. */
  @IsOptional() @IsUUID() accountId?: string;
}

/**
 * WhatsApp assistant (/whatsapp in the SPA): connected WATI accounts and
 * their chats. Prefix: /api/wati — the global `api` prefix supplies `/api`.
 */
@ApiTags('wati')
@Controller('wati')
export class WatiAdminController {
  constructor(
    @InjectRepository(WatiConversation) private readonly conversations: Repository<WatiConversation>,
    @InjectRepository(WatiMessage) private readonly messages: Repository<WatiMessage>,
    private readonly service: WatiConversationService,
    private readonly accounts: WatiAccountsService,
    private readonly assistant: WatiAssistantService,
  ) {}

  @Get('status')
  @RequirePermissions('whatsapp.view')
  async status() {
    const counts = await this.conversations
      .createQueryBuilder('c')
      .select('c.account_id', 'accountId')
      .addSelect('c.status', 'status')
      .addSelect('c.lead_stage', 'stage')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('c.account_id')
      .addGroupBy('c.status')
      .addGroupBy('c.lead_stage')
      .getRawMany<{ accountId: string; status: string; stage: string; count: number }>();
    const unanswered = await this.messages
      .createQueryBuilder('m')
      .innerJoin(WatiConversation, 'c', 'c.id = m.conversation_id')
      .select('c.account_id', 'accountId')
      .addSelect('COUNT(*)::int', 'count')
      .where(`m.direction = 'in' AND m.replied_at IS NULL`)
      .groupBy('c.account_id')
      .getRawMany<{ accountId: string; count: number }>();
    return { anthropicConfigured: this.assistant.configured, counts, unanswered };
  }

  // ── Accounts ──

  @Get('accounts')
  @RequirePermissions('whatsapp.view')
  listAccounts() {
    return this.accounts.list();
  }

  /** name, apiEndpoint and apiToken are required (checked in the service). */
  @Post('accounts')
  @RequirePermissions('whatsapp.manage')
  createAccount(@Body() dto: WatiAccountUpdateDto, @CurrentUser() user?: User) {
    return this.accounts.create(dto, user?.id ?? null);
  }

  @Patch('accounts/:id')
  @RequirePermissions('whatsapp.manage')
  updateAccount(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: WatiAccountUpdateDto) {
    return this.accounts.update(id, dto);
  }

  @Post('accounts/:id/test')
  @RequirePermissions('whatsapp.manage')
  @Throttle({ short: { limit: 1, ttl: 1000 }, medium: { limit: 20, ttl: 60_000 } })
  testAccount(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.accounts.test(id);
  }

  @Get('accounts/:id/webhook')
  @RequirePermissions('whatsapp.manage')
  async webhook(@Param('id', new ParseUUIDPipe()) id: string) {
    return { path: `/api/wati/webhook/${await this.accounts.revealSecret(id)}` };
  }

  /** New secret: the old webhook URL stops working immediately. */
  @Post('accounts/:id/rotate-webhook')
  @RequirePermissions('whatsapp.manage')
  async rotate(@Param('id', new ParseUUIDPipe()) id: string) {
    return { path: `/api/wati/webhook/${await this.accounts.rotateSecret(id)}` };
  }

  // ── Conversations ──

  @Get('conversations')
  @RequirePermissions('whatsapp.view')
  async list(@Query() dto: WatiConversationListDto) {
    const page = dto.page ?? 1;
    const qb = this.conversations.createQueryBuilder('c').orderBy('c.lastInboundAt', 'DESC', 'NULLS LAST');
    if (dto.accountId) qb.andWhere('c.account_id = :accountId', { accountId: dto.accountId });
    if (dto.status) qb.andWhere('c.status = :status', { status: dto.status });
    if (dto.stage) qb.andWhere('c.lead_stage = :stage', { stage: dto.stage });
    const [items, total] = await qb.skip((page - 1) * 50).take(50).getManyAndCount();
    return { items, total, page, pageSize: 50 };
  }

  @Get('conversations/:id')
  @RequirePermissions('whatsapp.view')
  async get(@Param('id', new ParseUUIDPipe()) id: string) {
    const conversation = await this.conversations.findOneByOrFail({ id });
    const messages = await this.messages.find({
      where: { conversationId: id },
      order: { createdAt: 'ASC' },
      take: 500,
    });
    return { conversation, messages };
  }

  @Post('conversations/:id/return-to-bot')
  @RequirePermissions('whatsapp.manage')
  returnToBot(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.returnToBot(id);
  }

  @Post('conversations/:id/take-over')
  @RequirePermissions('whatsapp.manage')
  takeOver(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user?: User) {
    return this.service.takeOver(id, user?.email ?? null);
  }

  /**
   * Dry run: what the assistant would answer to these customer messages.
   * Calls Claude and part search, sends nothing to WhatsApp.
   */
  @Post('simulate')
  @RequirePermissions('whatsapp.manage')
  @Throttle({ short: { limit: 1, ttl: 1000 }, medium: { limit: 20, ttl: 60_000 } })
  async simulate(@Body() dto: WatiSimulateDto) {
    const account = dto.accountId ? await this.accounts.get(dto.accountId) : null;
    const result = await this.assistant.run({
      businessName: account?.businessName ?? 'PartsBazar360',
      partLinkTemplate: account?.partLinkTemplate ?? null,
      history: dto.messages.map((text) => ({ role: 'user' as const, text })),
      customerName: null,
      customerDetails: {},
      leadStage: 'new',
      priceAsked: dto.messages.some(asksForPrice) ? { repliesSince: 0 } : null,
    });
    // Same as a live handoff: the agent's summary gets the listed prices.
    if (result.handoff) result.handoff.summary = withPriceReference(result.handoff.summary, result.seenParts);
    return result;
  }
}
