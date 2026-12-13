import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PimController } from './pim.controller.js';
import { PimService } from './pim.service.js';

/**
 * Product Information Management: the product master loaded from a PIM
 * export, with search, gap and anomaly analysis, eBay readiness and
 * enrichment suggestions. Tables: pim_* (migration 1793100000000). Loading is
 * done by the `pim:import` script, not through HTTP.
 */
@Module({
  imports: [AuthModule],
  controllers: [PimController],
  providers: [PimService],
  exports: [PimService],
})
export class PimModule {}
