import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsModule } from '../../../channels/channels.module.js';
import { FeatureFlagModule } from '../../../common/feature-flags/feature-flag.module.js';
import { EbayAccountDeletionRequest } from './ebay-account-deletion-request.entity.js';
import { EbayAccountDeletionController } from './ebay-account-deletion.controller.js';
import { EbayAccountDeletionService } from './ebay-account-deletion.service.js';
import { EbayNotificationPublicKeyService } from './ebay-notification-public-key.service.js';

/** eBay Marketplace Account Deletion: /api/ebay/account-deletion + queue. */
@Module({
  imports: [
    TypeOrmModule.forFeature([EbayAccountDeletionRequest]),
    ChannelsModule,
    FeatureFlagModule,
  ],
  controllers: [EbayAccountDeletionController],
  providers: [EbayAccountDeletionService, EbayNotificationPublicKeyService],
  exports: [EbayAccountDeletionService],
})
export class EbayAccountDeletionModule {}
