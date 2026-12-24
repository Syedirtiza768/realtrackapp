import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { StoreListScopeDto } from './store-lists.dto.js';
import { TableEditsDto } from './store-table-edits.dto.js';
import { StoreTableEditsService } from './store-table-edits.service.js';

/** Editing live listings in the Published Listings table. */
@ApiTags('published-listings')
@ApiBearerAuth()
@Controller('published-listings/table-edits')
export class StoreTableEditsController {
  constructor(private readonly edits: StoreTableEditsService) {}

  @Post()
  @RequirePermissions('published_listings.manage')
  @ApiOperation({
    summary:
      'Change title, price and quantity of up to 200 live listings, each with its own values',
  })
  save(@CurrentUser() user: User, @Body() dto: TableEditsDto) {
    return this.edits.request(user, dto);
  }

  @Get('history')
  @RequirePermissions('published_listings.view')
  @ApiOperation({ summary: 'The latest changes made in the table' })
  history(@CurrentUser() user: User, @Query() scope: StoreListScopeDto) {
    return this.edits.history(user, scope.organizationId);
  }

  @Get('batches/:batchId')
  @RequirePermissions('published_listings.view')
  @ApiOperation({ summary: 'Result per listing of one save' })
  progress(
    @CurrentUser() user: User,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.edits.progress(user, scope.organizationId, batchId);
  }
}
