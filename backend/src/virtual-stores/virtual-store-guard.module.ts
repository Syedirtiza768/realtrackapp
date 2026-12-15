import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module.js';
import { VirtualStorePublishGuard } from './virtual-store-publish.guard.js';

/**
 * The publish guard on its own, so EbayIntegrationsModule can use it without
 * importing VirtualStoresModule (which itself needs EbayIntegrationsModule).
 */
@Module({
  imports: [ChannelsModule],
  providers: [VirtualStorePublishGuard],
  exports: [VirtualStorePublishGuard],
})
export class VirtualStoreGuardModule {}
