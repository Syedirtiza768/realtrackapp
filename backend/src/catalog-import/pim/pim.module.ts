import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { ChannelsModule } from '../../channels/channels.module.js';
import { FitmentModule } from '../../fitment/fitment.module.js';
import { StockModule } from '../../stock/stock.module.js';
import { PimController } from './pim.controller.js';
import { PimService } from './pim.service.js';

@Module({
  imports: [AuthModule, ChannelsModule, FitmentModule, StockModule],
  controllers: [PimController],
  providers: [PimService],
  exports: [PimService],
})
export class PimOperationsModule {}
