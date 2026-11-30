import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  StudioFixDto,
  StudioRecheckDto,
  StudioResolveDto,
  StudioStartDto,
} from './fashion-publish-studio.dto.js';
import { FashionPublishStudioService } from './fashion-publish-studio.service.js';

/**
 * Fashion Publish Studio (global prefix → /api/fashion/publish-studio):
 * choose SKUs, one store, Claude check + enrichment, auto-publish what passes,
 * grouped report with on-the-spot fixes. Live runs additionally need
 * fashion.publish.ai_auto, checked in the batch service.
 */
@Controller('fashion/publish-studio')
@RequirePermissions('fashion.access')
export class FashionPublishStudioController {
  constructor(private readonly studio: FashionPublishStudioService) {}

  @Get('capabilities')
  @RequirePermissions('fashion.access', 'fashion.listings.view')
  capabilities(@CurrentUser() user: User) {
    return this.studio.capabilities(user);
  }

  @Get('locations')
  @RequirePermissions('fashion.access', 'fashion.listings.view')
  locations(
    @CurrentUser() user: User,
    @Query('organizationId') organizationId?: string,
  ) {
    return this.studio.locations(user, organizationId);
  }

  @Get('search')
  @RequirePermissions('fashion.access', 'fashion.listings.view')
  search(
    @CurrentUser() user: User,
    @Query('q') q = '',
    @Query('organizationId') organizationId?: string,
  ) {
    return this.studio.search(user, String(q).slice(0, 120), organizationId);
  }

  @Post('resolve')
  @RequirePermissions('fashion.access', 'fashion.listings.view')
  resolve(@Body() dto: StudioResolveDto, @CurrentUser() user: User) {
    return this.studio.resolve(user, dto);
  }

  @Post('runs')
  @RequirePermissions('fashion.access', 'fashion.publish')
  start(@Body() dto: StudioStartDto, @CurrentUser() user: User) {
    return this.studio.start(user, dto);
  }

  @Get('runs')
  @RequirePermissions('fashion.access', 'fashion.listings.view')
  list(
    @CurrentUser() user: User,
    @Query('organizationId') organizationId?: string,
  ) {
    return this.studio.listRuns(user, organizationId);
  }

  @Get('runs/:id')
  @RequirePermissions('fashion.access', 'fashion.listings.view')
  report(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
    @Query('organizationId') organizationId?: string,
  ) {
    return this.studio.report(user, id, organizationId);
  }

  @Get('runs/:id/tracking')
  @RequirePermissions('fashion.access', 'fashion.listings.view')
  tracking(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
    @Query('organizationId') organizationId?: string,
  ) {
    return this.studio.tracking(user, id, organizationId);
  }

  @Post('runs/:id/fixes')
  @RequirePermissions('fashion.access', 'fashion.listings.update')
  fixes(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StudioFixDto,
    @CurrentUser() user: User,
  ) {
    return this.studio.applyFixes(user, id, dto);
  }

  @Post('runs/:id/recheck')
  @RequirePermissions('fashion.access', 'fashion.publish')
  recheck(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StudioRecheckDto,
    @CurrentUser() user: User,
  ) {
    return this.studio.recheck(user, id, dto);
  }
}
