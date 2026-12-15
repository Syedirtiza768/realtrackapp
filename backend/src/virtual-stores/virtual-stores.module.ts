import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { EbayIntegrationsModule } from '../integrations/ebay/ebay-integrations.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { VirtualStoreClaim } from './entities/virtual-store-claim.entity.js';
import { VirtualStoreListing } from './entities/virtual-store-listing.entity.js';
import { VirtualStoreUpkeepService } from './virtual-store-upkeep.service.js';
import { VirtualStoresController } from './virtual-stores.controller.js';
import { VirtualStoresService } from './virtual-stores.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([VirtualStoreClaim, VirtualStoreListing]),
    AuthModule,
    ChannelsModule,
    EbayIntegrationsModule,
    NotificationsModule,
    SchedulerModule,
  ],
  controllers: [VirtualStoresController],
  providers: [VirtualStoresService, VirtualStoreUpkeepService],
  exports: [VirtualStoresService],
})
export class VirtualStoresModule {}
