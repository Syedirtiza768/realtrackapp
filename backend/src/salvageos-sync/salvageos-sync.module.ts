import { Module } from '@nestjs/common';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { SalvageosSyncService } from './salvageos-sync.service.js';
import { SalvageosClient } from './salvageos.client.js';

@Module({
  imports: [SchedulerModule],
  providers: [SalvageosClient, SalvageosSyncService],
})
export class SalvageosSyncModule {}
