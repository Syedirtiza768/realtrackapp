import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { User } from '../auth/entities/user.entity.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { McpOAuthClient } from './entities/mcp-oauth-client.entity.js';
import { McpOAuthToken } from './entities/mcp-oauth-token.entity.js';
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
    TypeOrmModule.forFeature([McpOAuthClient, McpOAuthToken, User]),
    AuthModule,
    RbacModule,
  ],
  controllers: [McpOAuthController, McpController],
  providers: [
    McpConfig,
    McpOAuthService,
    McpInternalApi,
    McpToolsService,
    McpServerService,
  ],
})
export class McpModule {}
