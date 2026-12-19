import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { User } from '../auth/entities/user.entity.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { McpOAuthClient } from './entities/mcp-oauth-client.entity.js';
import { McpOAuthToken } from './entities/mcp-oauth-token.entity.js';
import { McpAccessService } from './mcp-access.js';
import {
  MCP_ACTIONS_QUEUE,
  McpActionProcessor,
  McpActionRunner,
} from './mcp-action-runner.js';
import { McpActionStore } from './mcp-action-store.js';
import { McpApprovalsController } from './mcp-approvals.controller.js';
import { McpImageStager } from './mcp-image-stager.js';
import { McpImageFetcher } from './mcp-image-tools.js';
import { StorageModule } from '../storage/storage.module.js';
import { McpInternalApi } from './mcp-internal-api.js';
import { McpOAuthController } from './mcp-oauth.controller.js';
import { McpOAuthService } from './mcp-oauth.service.js';
import { McpServerService } from './mcp-server.service.js';
import { McpToolsService } from './mcp-tools.service.js';
import { McpConfig } from './mcp.config.js';
import { McpController } from './mcp.controller.js';

/**
 * MCP server for AI assistants (Claude, ChatGPT and other MCP clients):
 * POST /api/mcp with OAuth 2.1 sign-in through the user's Omni Core account.
 * See docs/architecture/MCP_SERVER.md.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      McpOAuthClient,
      McpOAuthToken,
      User,
      Store,
      UserStoreAssignment,
    ]),
    BullModule.registerQueue({ name: MCP_ACTIONS_QUEUE }),
    AuthModule,
    RbacModule,
    StorageModule,
  ],
  controllers: [McpOAuthController, McpController, McpApprovalsController],
  providers: [
    McpConfig,
    McpOAuthService,
    McpInternalApi,
    McpAccessService,
    McpActionStore,
    McpActionRunner,
    McpActionProcessor,
    McpImageFetcher,
    McpImageStager,
    McpToolsService,
    McpServerService,
  ],
})
export class McpModule {}
