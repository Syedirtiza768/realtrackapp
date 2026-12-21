import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { TeamsService } from './teams.service.js';
import { CreateTeamDto } from './dto/create-team.dto.js';
import { UpdateTeamDto } from './dto/update-team.dto.js';
import { SetTeamMembersDto } from './dto/set-team-members.dto.js';
import { SetTeamStoresDto } from './dto/set-team-stores.dto.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';

@ApiTags('Teams')
@Controller('teams')
export class TeamsController {
  constructor(
    private readonly teamsService: TeamsService,
    private readonly rbac: RbacService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  /**
   * Team stores give members access to those stores, so whoever changes a
   * team's stores or people must administer the stores concerned.
   */
  private async assertStores(user: User, storeIds: string[]) {
    for (const id of storeIds)
      await this.storeAccess.assertStoreAccess(user, id, 'admin');
  }

  @Get()
  @RequirePermissions('teams.view')
  @ApiOperation({
    summary: 'List teams (all for admins, member teams for others)',
  })
  async list(@CurrentUser() user: User) {
    const viewAll = await this.rbac.userHasPermission(user.id, 'teams.manage');
    const teams = await this.teamsService.listTeams(viewAll, user.id);
    return { teams };
  }

  @Get(':id/members')
  @RequirePermissions('teams.manage')
  @ApiOperation({ summary: 'List user IDs assigned to a team' })
  async getMembers(@Param('id', ParseUUIDPipe) id: string) {
    const userIds = await this.teamsService.getMemberUserIds(id);
    return { userIds };
  }

  @Post()
  @RequirePermissions('teams.manage')
  @ApiOperation({ summary: 'Create a team' })
  async create(@Body() dto: CreateTeamDto) {
    const team = await this.teamsService.createTeam(dto);
    return { team };
  }

  @Patch(':id')
  @RequirePermissions('teams.manage')
  @ApiOperation({ summary: 'Update a team' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTeamDto,
    @CurrentUser() user: User,
  ) {
    if (dto.active)
      await this.assertStores(user, await this.teamsService.getStoreIds(id));
    const team = await this.teamsService.updateTeam(id, dto);
    return { team };
  }

  @Put(':id/members')
  @RequirePermissions('teams.manage')
  @ApiOperation({ summary: 'Replace team member assignments' })
  async setMembers(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetTeamMembersDto,
    @CurrentUser() user: User,
  ) {
    await this.assertStores(user, await this.teamsService.getStoreIds(id));
    const userIds = await this.teamsService.setMembers(id, dto);
    return { userIds };
  }

  @Put(':id/stores')
  @RequirePermissions('teams.manage')
  @ApiOperation({ summary: 'Replace the stores a team runs' })
  async setStores(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetTeamStoresDto,
    @CurrentUser() user: User,
  ) {
    const before = new Set(await this.teamsService.getStoreIds(id));
    const after = new Set(dto.storeIds);
    await this.assertStores(user, [
      ...dto.storeIds.filter((s) => !before.has(s)),
      ...[...before].filter((s) => !after.has(s)),
    ]);
    const storeIds = await this.teamsService.setStores(
      id,
      dto.storeIds,
      user.id,
    );
    return { storeIds };
  }
}
