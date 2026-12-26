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
import {
  ConversationQueryDto,
  InboxQueryDto,
  ReplyDraftDto,
  ReplyDraftsSwitchDto,
} from './store-inbox.dto.js';
import { StoreInboxService } from './store-inbox.service.js';
import {
  ANY_STORE_WORKSPACE_PERMISSION,
  inStoreVertical,
  StoreWorkspaceAccess,
  type StoreCapability,
} from './store-vertical.scope.js';

/**
 * One inbox for every Fashion store, with reply drafts by Claude. Sending an
 * answer stays on the store's own route (`:storeId/questions/answer`).
 * Rules: docs/product/store-inbox.md.
 */
@ApiTags('store-workspace')
@ApiBearerAuth()
@RequireAnyPermission(...ANY_STORE_WORKSPACE_PERMISSION)
@Controller('store-workspace/:workspace')
export class StoreInboxController {
  constructor(
    private readonly access: StoreWorkspaceAccess,
    private readonly inbox: StoreInboxService,
  ) {}

  private async go<T>(
    user: User,
    workspace: string,
    capability: StoreCapability,
    work: () => Promise<T>,
  ): Promise<T> {
    if (workspace !== 'fashion')
      throw new NotFoundException(
        'The inbox for all stores is only available for Fashion.',
      );
    await this.access.assert(user, capability, 'fashion');
    return inStoreVertical('fashion', work);
  }

  @Get('inbox')
  async list(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Query() query: InboxQueryDto,
  ) {
    const found = await this.go(user, workspace, 'buyers', () =>
      this.inbox.list(user, query),
    );
    return { ...found, may: await this.access.capabilities(user, 'fashion') };
  }

  @Get(':storeId/conversation')
  conversation(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: ConversationQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.inbox.conversation(user, storeId, query),
    );
  }

  @Post(':storeId/questions/draft')
  draft(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: ReplyDraftDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.inbox.draft(user, storeId, dto),
    );
  }

  @Post(':storeId/reply-drafts')
  switchDrafts(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: ReplyDraftsSwitchDto,
  ) {
    return this.go(user, workspace, 'automate', () =>
      this.inbox.setDrafts(user, storeId, dto),
    );
  }
}
