import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { DashboardService, type DashboardScope } from './dashboard.service.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { User } from '../auth/entities/user.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { AuditLogQueryDto, SalesQueryDto } from './dto/dashboard.dto.js';

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
@RequirePermissions('dashboard.view')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  /** Users without "all stores" access see numbers for their stores only. */
  private async scope(user: User | undefined): Promise<DashboardScope> {
    return { storeIds: await this.storeAccess.resolveStoreFilter(user) };
  }

  @Get('summary')
  @ApiOperation({ summary: 'Get dashboard summary (cached)' })
  async getSummary(
    @CurrentUser() user: User,
    @Query('storeId') storeId?: string,
  ) {
    return this.dashboardService.getSummary(storeId, await this.scope(user));
  }

  @Get('sales')
  @ApiOperation({ summary: 'Get sales data (by day, by channel, top items)' })
  async getSales(@Query() dto: SalesQueryDto, @CurrentUser() user: User) {
    return this.dashboardService.getSales(dto, await this.scope(user));
  }

  @Get('activity')
  @ApiOperation({ summary: 'Get recent activity from audit logs' })
  getActivity(@Query() dto: AuditLogQueryDto) {
    return this.dashboardService.getActivity(dto);
  }

  @Get('channel-health')
  @ApiOperation({ summary: 'Get channel sync health status' })
  getChannelHealth() {
    return this.dashboardService.getChannelHealth();
  }

  @Get('kpis')
  @ApiOperation({ summary: 'Get key performance indicators' })
  async getKpis(@CurrentUser() user: User) {
    return this.dashboardService.getKpis(await this.scope(user));
  }

  @Get('inventory-alerts')
  @ApiOperation({ summary: 'Get low stock and out of stock alerts' })
  getInventoryAlerts() {
    return this.dashboardService.getInventoryAlerts();
  }

  @Get('multi-store')
  @ApiOperation({
    summary: 'Get multi-store, AI enhancement, and demo simulation metrics',
  })
  getMultiStoreMetrics() {
    return this.dashboardService.getMultiStoreMetrics();
  }
}

@ApiTags('Audit Logs')
@ApiBearerAuth()
@Controller('audit-logs')
@RequirePermissions('audit.view')
export class AuditLogController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get()
  @ApiOperation({ summary: 'Query audit logs' })
  getAuditLogs(@Query() dto: AuditLogQueryDto) {
    return this.dashboardService.getActivity(dto);
  }
}
