import { Body, Controller, HttpCode, HttpStatus, Logger, NotFoundException, Param, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator.js';
import { WatiAccountsService } from './wati-accounts.service.js';
import { WatiConversationService, type WatiWebhookPayload } from './wati-conversation.service.js';

/**
 * WATI webhook: POST /api/wati/webhook/<secret>. Each connected WATI account
 * has its own secret (shown on the /whatsapp page); the secret picks the
 * account. Public (WATI sends no JWT and does not sign webhooks), so the
 * secret path segment is the authentication. Always answers fast: the reply
 * is written by the wati-inbound queue.
 */
@ApiExcludeController()
@Controller('wati')
export class WatiWebhookController {
  private readonly logger = new Logger(WatiWebhookController.name);

  constructor(
    private readonly accounts: WatiAccountsService,
    private readonly conversations: WatiConversationService,
  ) {}

  @Public()
  @SkipThrottle({ short: true, medium: true, long: true })
  @Post('webhook/:secret')
  @HttpCode(HttpStatus.OK)
  async webhook(@Param('secret') secret: string, @Body() body: WatiWebhookPayload) {
    const account = await this.accounts.findBySecret(secret);
    if (!account || !account.isActive) throw new NotFoundException();
    try {
      return await this.conversations.ingest(account, body);
    } catch (error) {
      // A 5xx makes WATI retry; the unique message id keeps retries harmless.
      this.logger.error(`WATI webhook failed (${account.name}): ${(error as Error).message}`);
      throw error;
    }
  }
}
