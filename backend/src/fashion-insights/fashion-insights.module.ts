import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsModule } from '../channels/channels.module.js';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { FashionMarketImport } from './entities/fashion-market-import.entity.js';
import { FashionMarketListing } from './entities/fashion-market-listing.entity.js';
import { FashionMarketOrderLine } from './entities/fashion-market-order-line.entity.js';
import { FashionMarketSeller } from './entities/fashion-market-seller.entity.js';
import { FashionInsightsController } from './fashion-insights.controller.js';
import { FashionInsightsImportService } from './fashion-insights-import.service.js';
import { FashionInsightsService } from './fashion-insights.service.js';
import { FashionInsightsStore } from './fashion-insights.store.js';
import { FashionInsightsSyncService } from './fashion-insights-sync.service.js';

/** Fashion sales insights: 3Dsellers baseline + live eBay sync + dashboard API. */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      FashionMarketImport,
      FashionMarketListing,
      FashionMarketOrderLine,
      FashionMarketSeller,
    ]),
    ChannelsModule,
    SchedulerModule,
  ],
  controllers: [FashionInsightsController],
  providers: [
    FashionInsightsStore,
    FashionInsightsService,
    FashionInsightsImportService,
    FashionInsightsSyncService,
  ],
})
export class FashionInsightsModule {}
