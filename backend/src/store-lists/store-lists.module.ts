import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PimOperationsModule } from '../catalog-import/pim/pim.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { EbayIntegrationsModule } from '../integrations/ebay/ebay-integrations.module.js';
import { VirtualStoreGuardModule } from '../virtual-stores/virtual-store-guard.module.js';
import { StoreListEnrichService } from './store-list-enrich.service.js';
import { StoreListPricesProcessor } from './store-list-prices.processor.js';
import {
  STORE_LIST_PRICE_QUEUE,
  StoreListPricesService,
} from './store-list-prices.service.js';
import { StoreListPublishService } from './store-list-publish.service.js';
import { StoreListSpecificsService } from './store-list-specifics.service.js';
import { StoreListsController } from './store-lists.controller.js';
import { StoreListsService } from './store-lists.service.js';

@Module({
  imports: [
    BullModule.registerQueue({ name: STORE_LIST_PRICE_QUEUE }),
    AuthModule,
    ChannelsModule,
    EbayIntegrationsModule,
    PimOperationsModule,
    SchedulerModule,
    VirtualStoreGuardModule,
  ],
  controllers: [StoreListsController],
  providers: [
    StoreListsService,
    StoreListPricesService,
    StoreListPricesProcessor,
    StoreListPublishService,
    StoreListEnrichService,
    StoreListSpecificsService,
  ],
  exports: [StoreListsService],
})
export class StoreListsModule {}
