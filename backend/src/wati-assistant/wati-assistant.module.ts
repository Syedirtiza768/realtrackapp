import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TokenEncryptionService } from '../channels/token-encryption.service.js';
import { AnthropicModule } from '../common/anthropic/anthropic.module.js';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { PartsSearchModule } from '../parts-search/parts-search.module.js';
import { WatiAccount } from './entities/wati-account.entity.js';
import { WatiConversation } from './entities/wati-conversation.entity.js';
import { WatiMessage } from './entities/wati-message.entity.js';
import { WatiAccountsService } from './wati-accounts.service.js';
import { WatiAdminController } from './wati-admin.controller.js';
import { WatiAssistantService } from './wati-assistant.service.js';
import { WatiClient } from './wati.client.js';
import { WATI_INBOUND_QUEUE } from './wati.constants.js';
import { WatiConversationService } from './wati-conversation.service.js';
import { WatiInboundProcessor } from './wati-inbound.processor.js';
import { WatiSweeperService } from './wati-sweeper.service.js';
import { WatiWebhookController } from './wati-webhook.controller.js';

/**
 * WhatsApp sales assistant over WATI (docs/architecture/WATI_ASSISTANT.md).
 * Any number of WATI accounts are connected from /whatsapp (wati_accounts);
 * webhook → wati-inbound queue → Claude Haiku 5.5 with buyer-facing part
 * search → reply via WATI, handoff of near-close buyers to a human operator,
 * and a sweeper so no inbound message stays unanswered.
 */
@Module({
  imports: [
    AnthropicModule,
    PartsSearchModule,
    SchedulerModule,
    TypeOrmModule.forFeature([WatiAccount, WatiConversation, WatiMessage]),
    BullModule.registerQueue({
      name: WATI_INBOUND_QUEUE,
      defaultJobOptions: {
        removeOnComplete: { count: 1000 },
        removeOnFail: { count: 1000 },
      },
    }),
  ],
  controllers: [WatiWebhookController, WatiAdminController],
  providers: [
    TokenEncryptionService,
    WatiClient,
    WatiAccountsService,
    WatiAssistantService,
    WatiConversationService,
    WatiInboundProcessor,
    WatiSweeperService,
  ],
})
export class WatiAssistantModule {}
