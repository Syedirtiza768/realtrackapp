import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Queue for eBay Marketplace Account Deletion notifications (2026-12-06).
 * POST /api/ebay/account-deletion stores each verified notification here as
 * `pending`, de-duplicated on eBay's notification id. No erasure runs yet; it
 * is gated by the `ebay_account_deletion_erasure` feature flag, which
 * FeatureFlagModule seeds off on boot.
 */
export class EbayAccountDeletionRequests1792900000000 implements MigrationInterface {
  name = 'EbayAccountDeletionRequests1792900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ebay_account_deletion_requests" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "notification_id" varchar(255) NOT NULL,
        "topic" varchar(80) NOT NULL,
        "schema_version" varchar(20),
        "event_date" timestamptz,
        "publish_date" timestamptz,
        "publish_attempt_count" int,
        "ebay_username" varchar(255),
        "ebay_user_id" varchar(255),
        "eias_token" text,
        "status" varchar(20) NOT NULL DEFAULT 'pending',
        "received_at" timestamptz NOT NULL DEFAULT now(),
        "processed_at" timestamptz,
        "last_error" text,
        CONSTRAINT "pk_ebay_account_deletion_requests" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_ebay_account_deletion_requests_notification_id" ON "ebay_account_deletion_requests" ("notification_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_ebay_account_deletion_requests_status" ON "ebay_account_deletion_requests" ("status", "received_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS "ebay_account_deletion_requests"`,
    );
  }
}
