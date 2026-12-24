import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PimOperationsModule } from '../catalog-import/pim/pim.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { EbayIntegrationsModule } from '../integrations/ebay/ebay-integrations.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { PublishedListingsModule } from '../published-listings/published-listings.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { StoreListDesignsService } from './store-list-designs.service.js';
import { StoreListEnrichService } from './store-list-enrich.service.js';
import { StoreListPricesProcessor } from './store-list-prices.processor.js';
import {
  STORE_LIST_PRICE_QUEUE,
  StoreListPricesService,
} from './store-list-prices.service.js';
import { StoreListOverviewService } from './store-list-overview.service.js';
import { StoreListPublishService } from './store-list-publish.service.js';
import { StoreListSpecificsService } from './store-list-specifics.service.js';
import { StoreListsController } from './store-lists.controller.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreLiveEbayService } from './store-live-ebay.service.js';
import { StoreLiveProcessor } from './store-live.processor.js';
import { STORE_LIVE_QUEUE, StoreLiveService } from './store-live.service.js';
import { StoreOrderActionsService } from './store-order-actions.service.js';
import { StoreOrdersController } from './store-orders.controller.js';
import { StoreOrdersService } from './store-orders.service.js';
import { StorePhotoTemplatesService } from './store-photo-templates.service.js';
import { StoreReturnsService } from './store-returns.service.js';
import { StoreTableEditsController } from './store-table-edits.controller.js';
import { StoreTableEditsService } from './store-table-edits.service.js';

@Module({
  imports: [
    BullModule.registerQueue(
      { name: STORE_LIST_PRICE_QUEUE },
      { name: STORE_LIVE_QUEUE },
    ),
    AuthModule,
    ChannelsModule,
    EbayIntegrationsModule,
    OrdersModule,
    PimOperationsModule,
    PublishedListingsModule,
    SchedulerModule,
    StorageModule,
  ],
  controllers: [
    StoreListsController,
    StoreOrdersController,
    StoreTableEditsController,
  ],
  providers: [
    StoreListsService,
    StoreListPricesService,
    StoreListPricesProcessor,
    StoreListPublishService,
    StoreListOverviewService,
    StoreLiveEbayService,
    StoreLiveService,
    StoreLiveProcessor,
    StorePhotoTemplatesService,
    StoreListEnrichService,
    StoreListDesignsService,
    StoreListSpecificsService,
    StoreOrderActionsService,
    StoreOrdersService,
    StoreReturnsService,
    StoreTableEditsService,
  ],
  exports: [StoreListsService],
})
export class StoreListsModule {}
