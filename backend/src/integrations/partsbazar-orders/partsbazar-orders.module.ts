import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Store } from '../../channels/entities/store.entity.js';
import { Order } from '../../orders/entities/order.entity.js';
import { OrdersModule } from '../../orders/orders.module.js';
import { PartsbazarOrdersController } from './partsbazar-orders.controller.js';
import { PartsbazarOrdersGuard } from './partsbazar-orders.guard.js';
import { PartsbazarOrdersService } from './partsbazar-orders.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Order, Store]), OrdersModule],
  controllers: [PartsbazarOrdersController],
  providers: [PartsbazarOrdersService, PartsbazarOrdersGuard],
})
export class PartsbazarOrdersModule {}
