import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PimOperationsModule } from '../catalog-import/pim/pim.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { StoreListsController } from './store-lists.controller.js';
import { StoreListsService } from './store-lists.service.js';

@Module({
  imports: [AuthModule, ChannelsModule, PimOperationsModule, SchedulerModule],
  controllers: [StoreListsController],
  providers: [StoreListsService],
  exports: [StoreListsService],
})
export class StoreListsModule {}
