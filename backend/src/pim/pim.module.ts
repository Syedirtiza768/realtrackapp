import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { PimController } from './pim.controller.js';
import { PimStockSourcesService } from './pim-stock-sources.service.js';
import { PimService } from './pim.service.js';

/**
 * Product Information Management: the product master loaded from a PIM
 * export, with search, gap and anomaly analysis, eBay readiness and
 * enrichment suggestions. Tables: pim_* (migration 1793100000000). The export
 * file is loaded by the `pim:import` script, not through HTTP; automotive
 * catalogue products are synced in daily (pim-catalog-sync.ts, cron
 * `pim-daily-sync`) and by every manual analysis run.
 */
@Module({
  imports: [AuthModule, SchedulerModule],
  controllers: [PimController],
  providers: [PimService, PimStockSourcesService],
  exports: [PimService, PimStockSourcesService],
})
export class PimModule {}
