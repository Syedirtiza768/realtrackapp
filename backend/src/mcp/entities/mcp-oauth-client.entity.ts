import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * An OAuth client registered through RFC 7591 dynamic client registration
 * (POST /api/mcp/oauth/register). Claude and ChatGPT register one of these
 * automatically the first time a user adds Omni Core as a connector.
 */
@Entity('mcp_oauth_clients')
export class McpOAuthClient {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Public identifier handed to the client (random, not the row id). */
  @Column({ name: 'client_id', type: 'varchar', length: 100 })
  clientId: string;

  /** sha256 of the client secret; null for public clients (auth method none). */
  @Column({
    name: 'client_secret_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  clientSecretHash: string | null;

  @Column({ name: 'client_name', type: 'varchar', length: 200 })
  clientName: string;

  @Column({ name: 'redirect_uris', type: 'jsonb' })
  redirectUris: string[];

  /** none | client_secret_post | client_secret_basic */
  @Column({ name: 'token_endpoint_auth_method', type: 'varchar', length: 40 })
  tokenEndpointAuthMethod: string;

  @Column({ name: 'client_uri', type: 'varchar', length: 500, nullable: true })
  clientUri: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;
}
