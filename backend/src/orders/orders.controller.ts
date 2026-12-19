import {
  Controller,
  Get,
  Patch,
  Post,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { OrdersService } from './orders.service.js';
import { OrderFulfillmentService } from './order-fulfillment.service.js';
import { EbayOrderImportService } from './order-import-ebay.service.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { User } from '../auth/entities/user.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import type { OrderReadScope } from './orders.service.js';
import {
  OrdersQueryDto,
  UpdateOrderStatusDto,
  UpdateShippingDto,
  RefundDto,
  BulkShipDto,
  BulkCancelDto,
  CsvTrackingUploadDto,
  ManualImportDto,
} from './dto/orders.dto.js';

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly fulfillmentService: OrderFulfillmentService,
    private readonly ebayImportService: EbayOrderImportService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  /** Users without "all stores" access only read orders of their assigned stores. */
  private async readScope(user: User | undefined): Promise<OrderReadScope> {
    return { storeIds: await this.storeAccess.resolveStoreFilter(user) };
  }

  @Get()
  @RequirePermissions('orders.view')
  @ApiOperation({ summary: 'List orders (paginated, filtered)' })
  async findAll(@Query() dto: OrdersQueryDto, @CurrentUser() user: User) {
    return this.ordersService.findAll(dto, await this.readScope(user));
  }

  @Get('stats')
  @RequirePermissions('orders.view')
  @ApiOperation({ summary: 'Order count by status' })
  async getStats(@CurrentUser() user: User) {
    return this.ordersService.getStats(await this.readScope(user));
  }

  @Get(':id')
  @RequirePermissions('orders.view')
  @ApiOperation({ summary: 'Order detail with items' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ) {
    return this.ordersService.findOne(id, await this.readScope(user));
  }

  @Patch(':id/status')
  @RequirePermissions('orders.update')
  @ApiOperation({ summary: 'Transition order status (FSM enforced)' })
  updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    return this.ordersService.transitionStatus(id, dto.status, dto.reason);
  }

  @Patch(':id/shipping')
  @RequirePermissions('orders.ship')
  @ApiOperation({
    summary: 'Add/update tracking number (auto-ships if processing)',
  })
  updateShipping(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateShippingDto,
  ) {
    return this.ordersService.updateShipping(id, dto);
  }

  @Post(':id/refund')
  @RequirePermissions('orders.refund')
  @ApiOperation({ summary: 'Process refund' })
  refund(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundDto) {
    return this.ordersService.processRefund(id, dto);
  }

  /* ─── Phase 4: Bulk Operations ─── */

  @Post(':id/ship')
  @RequirePermissions('orders.ship')
  @ApiOperation({
    summary: 'Mark single order as shipped (pushes tracking to eBay)',
  })
  shipOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateShippingDto,
  ) {
    return this.fulfillmentService.markShipped(id, {
      carrier: dto.trackingCarrier ?? 'OTHER',
      trackingNumber: dto.trackingNumber,
    });
  }

  @Post('bulk/ship')
  @RequirePermissions('orders.ship')
  @ApiOperation({ summary: 'Bulk ship multiple orders with tracking info' })
  bulkShip(@Body() dto: BulkShipDto) {
    return this.fulfillmentService.bulkShip(dto.items);
  }

  @Post('bulk/cancel')
  @RequirePermissions('orders.update')
  @ApiOperation({ summary: 'Bulk cancel multiple orders' })
  bulkCancel(@Body() dto: BulkCancelDto) {
    return this.fulfillmentService.bulkCancel(dto.orderIds, dto.reason);
  }

  @Post('bulk/tracking-upload')
  @RequirePermissions('orders.ship')
  @ApiOperation({ summary: 'Upload CSV tracking file to bulk-ship orders' })
  trackingUpload(@Body() dto: CsvTrackingUploadDto) {
    return this.fulfillmentService.processTrackingCsv(dto.csvContent);
  }

  @Post('import/ebay')
  @RequirePermissions('orders.import')
  @ApiOperation({
    summary: 'Manually trigger eBay order import (all stores or one store)',
  })
  importEbayOrders(@Body() dto: ManualImportDto) {
    if (dto.storeId) {
      return this.ebayImportService.importFromStore(dto.storeId);
    }
    return this.ebayImportService.importFromAllStores();
  }

  @Post('import/ebay/refresh-status')
  @RequirePermissions('orders.import')
  @ApiOperation({
    summary:
      'Re-read the eBay status of known orders created in the last N days (default 90, max 90); never imports missing orders',
  })
  refreshEbayOrderStatuses(@Query('days') days?: string) {
    return this.ebayImportService.refreshRecentOrderStatuses(
      days ? Number(days) : 90,
    );
  }
}
