import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type McpTokenKind = 'access' | 'refresh';

/**
 * Opaque MCP access and refresh tokens. Only the sha256 of each token is
 * stored. A token acts as the user who approved it, with that user's current
 * RBAC permissions; it is never accepted by the rest of the /api surface.
 */
@Entity('mcp_oauth_tokens')
export class McpOAuthToken {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'token_hash', type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ type: 'varchar', length: 10 })
  kind: McpTokenKind;

  /** Public client_id of the client the token was issued to. */
  @Column({ name: 'client_id', type: 'varchar', length: 100 })
  clientId: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', length: 200 })
  scope: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  resource: string | null;

  /**
   * Shared by every token of one grant (the first authorization and each
   * refresh after it), so a whole connection can be revoked at once.
   */
  @Column({ name: 'grant_id', type: 'uuid' })
  grantId: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
