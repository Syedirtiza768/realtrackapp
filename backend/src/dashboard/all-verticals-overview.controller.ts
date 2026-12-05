import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequireAnyPermission } from '../rbac/decorators/require-permissions.decorator.js';
import { RbacService } from '../rbac/rbac.service.js';
import {
  normalizeProductVertical,
  type ProductVertical,
} from '../verticals/vertical.types.js';
import { AllVerticalsOverviewService } from './all-verticals-overview.service.js';

/** Each vertical's store overview is gated by that vertical's own dashboard permission. */
export const STORE_OVERVIEW_PERMISSION: Record<ProductVertical, string> = {
  automotive: 'dashboard.view',
  fashion: 'fashion.dashboard.view',
  business_industrial: 'business_industrial.dashboard.view',
};

@ApiTags('Dashboard')
@Controller('dashboard/store-overview')
export class AllVerticalsOverviewController {
  constructor(
    private readonly overview: AllVerticalsOverviewService,
    private readonly rbac: RbacService,
  ) {}

  @Get()
  @RequireAnyPermission(...Object.values(STORE_OVERVIEW_PERMISSION))
  @ApiOperation({
    summary:
      "One vertical's store overview: its stores, active listings per eBay site, inventory value, orders and their eBay status",
  })
  async get(
    @CurrentUser() user: User,
    @Query('vertical') verticalParam?: string,
    @Query('days') days?: string,
  ) {
    const vertical = normalizeProductVertical(verticalParam);
    const keys = await this.rbac.getPermissionKeysForUser(user.id);
    if (!keys.has(STORE_OVERVIEW_PERMISSION[vertical])) {
      throw new ForbiddenException(
        `Missing permission ${STORE_OVERVIEW_PERMISSION[vertical]}`,
      );
    }
    return this.overview.getOverview({
      days: days ? Number(days) : 30,
      vertical,
      canSeeCost: keys.has('stock.valuation.view'),
    });
  }
}
