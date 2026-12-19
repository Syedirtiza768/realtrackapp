import { Injectable, Logger } from '@nestjs/common';
import {
  buildInstructions,
  FALLBACK_INSTRUCTIONS,
  McpAccessService,
} from './mcp-access.js';
import { getPrompt, listPrompts, PromptArgumentError } from './mcp-prompts.js';
import { McpToolsService, type ToolCallContext } from './mcp-tools.service.js';
import { MCP_WRITE_PERMISSION } from './mcp.config.js';

/** Newest first. The server answers initialize with the client's version when it is listed. */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

const SERVER_INFO = {
  name: 'omni-core',
  title: 'Omni Core',
  version: '1.1.0',
};

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      error: { code: number; message: string; data?: unknown };
    };

const err = (
  id: string | number | null,
  code: number,
  message: string,
): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });

/**
 * Stateless MCP server (Streamable HTTP, JSON responses only). Every POST is
 * answered on its own, so no session id is issued and no SSE stream is kept.
 * Implements initialize, ping, tools/list, tools/call, prompts/list and
 * prompts/get. The initialize instructions are written for the signed-in
 * user: their workspaces, stores and the data areas their role opens.
 */
@Injectable()
export class McpServerService {
  private readonly logger = new Logger(McpServerService.name);

  constructor(
    private readonly tools: McpToolsService,
    private readonly access: McpAccessService,
  ) {}

  private async instructionsFor(ctx: ToolCallContext): Promise<string> {
    try {
      return buildInstructions(
        await this.access.profile(ctx.user, ctx.permissions),
        {
          canWrite: !!ctx.canWrite && ctx.permissions.has(MCP_WRITE_PERMISSION),
        },
      );
    } catch (e) {
      this.logger.warn(
        `MCP access profile failed for user ${ctx.user.id}: ${(e as Error).message}`,
      );
      return FALLBACK_INSTRUCTIONS;
    }
  }

  /** Returns null for notifications and stray responses, which get no reply. */
  async handle(
    message: unknown,
    ctx: ToolCallContext,
  ): Promise<JsonRpcResponse | null> {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return err(null, -32600, 'Invalid Request');
    }
    const msg = message as JsonRpcRequest;
    const hasId = 'id' in msg && msg.id !== undefined;
    if (typeof msg.method !== 'string') {
      // A JSON-RPC response from the client (we never send requests) or junk.
      return hasId && !('result' in msg || 'error' in msg)
        ? err(msg.id ?? null, -32600, 'Invalid Request')
        : null;
    }
    if (!hasId) return null; // notifications/initialized, notifications/cancelled, …
    const id = msg.id ?? null;
    if (msg.jsonrpc !== '2.0') return err(id, -32600, 'jsonrpc must be "2.0"');
    const params = msg.params ?? {};

    try {
      switch (msg.method) {
        case 'initialize': {
          const requested = params.protocolVersion;
          const protocolVersion =
            typeof requested === 'string' &&
            SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
              ? requested
              : SUPPORTED_PROTOCOL_VERSIONS[0];
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                prompts: { listChanged: false },
              },
              serverInfo: SERVER_INFO,
              instructions: await this.instructionsFor(ctx),
            },
          };
        }
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };
        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { tools: this.tools.list(ctx.permissions, !!ctx.canWrite) },
          };
        case 'tools/call': {
          const name = params.name;
          if (typeof name !== 'string') {
            return err(id, -32602, 'params.name is required');
          }
          const started = Date.now();
          const result = await this.tools.call(name, params.arguments, ctx);
          if (!result) return err(id, -32602, `Unknown tool: ${name}`);
          this.logger.log(
            `tool ${name} user=${ctx.user.id} ${result.isError ? 'error' : 'ok'} ${Date.now() - started}ms`,
          );
          return { jsonrpc: '2.0', id, result };
        }
        case 'prompts/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { prompts: listPrompts(ctx.permissions) },
          };
        case 'prompts/get': {
          const name = params.name;
          if (typeof name !== 'string') {
            return err(id, -32602, 'params.name is required');
          }
          let prompt: ReturnType<typeof getPrompt>;
          try {
            prompt = getPrompt(
              name,
              params.arguments,
              ctx.permissions,
              !!ctx.canWrite && ctx.permissions.has(MCP_WRITE_PERMISSION),
            );
          } catch (e) {
            if (e instanceof PromptArgumentError) {
              return err(id, -32602, e.message);
            }
            throw e;
          }
          if (!prompt) return err(id, -32602, `Unknown prompt: ${name}`);
          this.logger.log(`prompt ${name} user=${ctx.user.id}`);
          return { jsonrpc: '2.0', id, result: prompt };
        }
        // Clients probe these; answer with empty lists rather than errors.
        case 'resources/list':
          return { jsonrpc: '2.0', id, result: { resources: [] } };
        case 'resources/templates/list':
          return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
        default:
          return err(id, -32601, `Method not found: ${msg.method}`);
      }
    } catch (e) {
      this.logger.error(
        `MCP ${msg.method} failed for user ${ctx.user.id}: ${(e as Error).message}`,
        (e as Error).stack,
      );
      return err(id, -32603, 'Internal error');
    }
  }
}
