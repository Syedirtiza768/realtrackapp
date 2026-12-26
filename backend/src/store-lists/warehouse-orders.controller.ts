import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequireAnyPermission } from '../rbac/decorators/require-permissions.decorator.js';
import { StoreListScopeDto } from './store-lists.dto.js';
import {
  ANY_STORE_WORKSPACE_PERMISSION,
  inStoreVertical,
  StoreWorkspaceAccess,
  type StoreCapability,
} from './store-vertical.scope.js';
import {
  CheckOrderSheetDto,
  ChooseWarehouseDto,
  ConfirmTrackingDto,
  SaveOrderSheetDto,
  WarehouseLinesDto,
} from './warehouse-orders.dto.js';
import { WarehouseOrdersService } from './warehouse-orders.service.js';

/**
 * New Fashion orders on the warehouses' Google Sheets, tracking back to eBay.
 * Connecting a sheet also needs stock.warehouses.manage (checked in the
 * service). Rules: docs/product/warehouse-orders.md.
 */
@ApiTags('store-workspace')
@ApiBearerAuth()
@RequireAnyPermission(...ANY_STORE_WORKSPACE_PERMISSION)
@Controller('store-workspace/:workspace/warehouse-orders')
export class WarehouseOrdersController {
  constructor(
    private readonly access: StoreWorkspaceAccess,
    private readonly orders: WarehouseOrdersService,
  ) {}

  private async go<T>(
    user: User,
    workspace: string,
    capability: StoreCapability,
    work: () => Promise<T>,
  ): Promise<T> {
    if (workspace !== 'fashion')
      throw new NotFoundException(
        'Warehouse orders are only available for Fashion.',
      );
    await this.access.assert(user, capability, 'fashion');
    return inStoreVertical('fashion', work);
  }

  @Get()
  async page(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Query() scope: StoreListScopeDto,
  ) {
    const found = await this.go(user, workspace, 'buyers', () =>
      this.orders.page(user, scope.organizationId),
    );
    return { ...found, may: await this.access.capabilities(user, 'fashion') };
  }

  @Post('sheets/check')
  check(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Body() dto: CheckOrderSheetDto,
  ) {
    return this.go(user, workspace, 'ship', () =>
      this.orders.check(user, dto.organizationId, dto.link),
    );
  }

  @Post('sheets')
  save(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Body() dto: SaveOrderSheetDto,
  ) {
    return this.go(user, workspace, 'ship', () =>
      this.orders.saveSheet(user, dto),
    );
  }

  @Post('told')
  told(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Body() dto: WarehouseLinesDto,
  ) {
    return this.go(user, workspace, 'ship', () => this.orders.told(user, dto));
  }

  @Post('tracking')
  tracking(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Body() dto: ConfirmTrackingDto,
  ) {
    return this.go(user, workspace, 'ship', () =>
      this.orders.confirm(user, dto),
    );
  }

  @Post('lines/:id/warehouse')
  choose(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChooseWarehouseDto,
  ) {
    return this.go(user, workspace, 'ship', () =>
      this.orders.choose(user, id, dto),
    );
  }
}
