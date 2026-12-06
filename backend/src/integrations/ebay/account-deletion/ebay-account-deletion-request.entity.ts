import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type EbayAccountDeletionStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed';

/**
 * One verified eBay Marketplace Account Deletion notification, queued for
 * erasure. Rows are written by POST /api/ebay/account-deletion with status
 * `pending`; nothing processes them until the erasure flag
 * (`ebay_account_deletion_erasure`) is on and an erasure step exists.
 *
 * ebay_username / ebay_user_id / eias_token identify the eBay user whose data
 * must be removed. They are personal data: never log them, and clear them
 * once the request is completed.
 */
@Entity('ebay_account_deletion_requests')
@Index('idx_ebay_account_deletion_requests_status', ['status', 'receivedAt'])
export class EbayAccountDeletionRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** eBay's notification id, or `body-sha256:<hex>` if eBay sent none. */
  @Index('uq_ebay_account_deletion_requests_notification_id', {
    unique: true,
  })
  @Column({ name: 'notification_id', type: 'varchar', length: 255 })
  notificationId!: string;

  @Column({ type: 'varchar', length: 80 })
  topic!: string;

  @Column({
    name: 'schema_version',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  schemaVersion!: string | null;

  @Column({ name: 'event_date', type: 'timestamptz', nullable: true })
  eventDate!: Date | null;

  @Column({ name: 'publish_date', type: 'timestamptz', nullable: true })
  publishDate!: Date | null;

  @Column({ name: 'publish_attempt_count', type: 'int', nullable: true })
  publishAttemptCount!: number | null;

  @Column({
    name: 'ebay_username',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  ebayUsername!: string | null;

  @Column({
    name: 'ebay_user_id',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  ebayUserId!: string | null;

  @Column({ name: 'eias_token', type: 'text', nullable: true })
  eiasToken!: string | null;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status!: EbayAccountDeletionStatus;

  @CreateDateColumn({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt!: Date | null;

  /** Error text from a failed erasure attempt. Must not contain personal data. */
  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;
}
