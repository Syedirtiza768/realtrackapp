import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MCP connector OAuth (2026-12-07). Claude and ChatGPT register themselves in
 * mcp_oauth_clients (RFC 7591) and receive opaque tokens in mcp_oauth_tokens
 * after a user signs in with their Omni Core account at
 * /api/mcp/oauth/authorize. Only token hashes are stored. Authorization codes
 * live in Redis (10 minutes, single use), so they have no table.
 */
export class McpOAuth1793000000000 implements MigrationInterface {
  name = 'McpOAuth1793000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mcp_oauth_clients" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "client_id" varchar(100) NOT NULL,
        "client_secret_hash" varchar(64),
        "client_name" varchar(200) NOT NULL,
        "redirect_uris" jsonb NOT NULL,
        "token_endpoint_auth_method" varchar(40) NOT NULL,
        "client_uri" varchar(500),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "last_used_at" timestamptz,
        CONSTRAINT "pk_mcp_oauth_clients" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_mcp_oauth_clients_client_id" ON "mcp_oauth_clients" ("client_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mcp_oauth_tokens" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "token_hash" varchar(64) NOT NULL,
        "kind" varchar(10) NOT NULL,
        "client_id" varchar(100) NOT NULL,
        "user_id" uuid NOT NULL,
        "scope" varchar(200) NOT NULL,
        "resource" varchar(500),
        "grant_id" uuid NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "revoked_at" timestamptz,
        "last_used_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_mcp_oauth_tokens" PRIMARY KEY ("id"),
        CONSTRAINT "fk_mcp_oauth_tokens_user" FOREIGN KEY ("user_id")
          REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_mcp_oauth_tokens_token_hash" ON "mcp_oauth_tokens" ("token_hash")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_mcp_oauth_tokens_grant" ON "mcp_oauth_tokens" ("grant_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_mcp_oauth_tokens_user" ON "mcp_oauth_tokens" ("user_id", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "mcp_oauth_tokens"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "mcp_oauth_clients"`);
  }
}
