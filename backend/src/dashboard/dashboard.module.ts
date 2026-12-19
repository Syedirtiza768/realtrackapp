import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { AuditLog } from './entities/audit-log.entity.js';
import { DashboardCache } from './entities/dashboard-cache.entity.js';
import { SalesRecord } from './entities/sales-record.entity.js';
import { ListingRecord } from '../listings/listing-record.entity.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { DashboardService } from './dashboard.service.js';
import {
  DashboardController,
  AuditLogController,
} from './dashboard.controller.js';
import { AggregationProcessor } from './processors/aggregation.processor.js';
import { AllVerticalsOverviewService } from './all-verticals-overview.service.js';
import { AllVerticalsOverviewController } from './all-verticals-overview.controller.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AuditLog,
      DashboardCache,
      SalesRecord,
      ListingRecord,
      Store,
      UserStoreAssignment,
    ]),
    BullModule.registerQueue({ name: 'dashboard' }),
  ],
  controllers: [
    DashboardController,
    AuditLogController,
    AllVerticalsOverviewController,
  ],
  providers: [
    DashboardService,
    // Stateless; provided here so the dashboard can scope numbers to a
    // user's stores without importing the whole ChannelsModule.
    StoreAccessService,
    AggregationProcessor,
    AllVerticalsOverviewService,
  ],
  exports: [DashboardService, AllVerticalsOverviewService],
})
export class DashboardModule {}
