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
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../rbac/decorators/require-permissions.decorator.js';
import {
  CopyMessagesDto,
  MessageListQueryDto,
  MessageModeDto,
  MessageTextDto,
  SaveMeasurementsDto,
  SaveMessageRuleDto,
} from './store-auto-messages.dto.js';
import { StoreAutoMessagesService } from './store-auto-messages.service.js';
import { StoreListScopeDto } from './store-lists.dto.js';
import {
  ANY_STORE_WORKSPACE_PERMISSION,
  inStoreVertical,
  StoreWorkspaceAccess,
  type StoreCapability,
} from './store-vertical.scope.js';

/**
 * Automatic messages to buyers, Fashion stores only: the measurements and the
 * parcel dates behind them exist only there. Rules: docs/product/auto-messages.md.
 */
@ApiTags('store-workspace')
@ApiBearerAuth()
@RequireAnyPermission(...ANY_STORE_WORKSPACE_PERMISSION)
@Controller('store-workspace/:workspace/:storeId/auto-messages')
export class StoreAutoMessagesController {
  constructor(
    private readonly access: StoreWorkspaceAccess,
    private readonly messages: StoreAutoMessagesService,
  ) {}

  private async go<T>(
    user: User,
    workspace: string,
    capability: StoreCapability,
    work: () => Promise<T>,
  ): Promise<T> {
    if (workspace !== 'fashion')
      throw new NotFoundException(
        'Automatic messages are only available for Fashion stores.',
      );
    await this.access.assert(user, capability, 'fashion');
    return inStoreVertical('fashion', work);
  }

  @Get()
  overview(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.messages.overview(user, scope.organizationId, storeId),
    );
  }

  @Get('list')
  list(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: MessageListQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.messages.messages(user, storeId, query),
    );
  }

  @Post('mode')
  mode(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: MessageModeDto,
  ) {
    return this.go(user, workspace, 'automate', () =>
      this.messages.setMode(user, storeId, dto),
    );
  }

  // ─── The messages ───

  @Post('rules')
  saveRule(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: SaveMessageRuleDto,
  ) {
    return this.go(user, workspace, 'automate', () =>
      this.messages.saveRule(user, storeId, dto),
    );
  }

  @Post('rules/suggested')
  addSuggested(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'automate', () =>
      this.messages.addSuggested(user, scope.organizationId, storeId),
    );
  }

  @Get('rules/copyable')
  copyable(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'automate', () =>
      this.messages.copyable(user, scope.organizationId, storeId),
    );
  }

  @Post('rules/copy')
  copy(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: CopyMessagesDto,
  ) {
    return this.go(user, workspace, 'automate', () =>
      this.messages.copyFrom(user, storeId, dto),
    );
  }

  @Post('rules/:id/remove')
  removeRule(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'automate', () =>
      this.messages.removeRule(user, scope.organizationId, storeId, id),
    );
  }

  /** Shows an order's details, so it needs the right to see orders. */
  @Post('preview')
  preview(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: MessageTextDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.messages.preview(user, storeId, dto),
    );
  }

  // ─── Measurements ───

  @Get('measurements')
  measurements(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.messages.missingMeasurements(user, scope.organizationId, storeId),
    );
  }

  /** Changes the catalogue item, so it also needs the right to edit those. */
  @Post('measurements')
  @RequirePermissions('fashion.access', 'fashion.listings.update')
  saveMeasurements(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: SaveMeasurementsDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.messages.saveMeasurements(user, storeId, dto),
    );
  }

  // ─── One message ───

  @Post(':id/skip')
  skip(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.messages.skip(user, scope.organizationId, storeId, id),
    );
  }

  @Post(':id/retry')
  retry(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.messages.retry(user, scope.organizationId, storeId, id),
    );
  }
}
