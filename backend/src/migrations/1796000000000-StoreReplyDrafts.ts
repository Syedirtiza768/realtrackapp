import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reply drafts by Claude for buyer questions (docs/product/store-inbox.md).
 *
 * - store_message_settings.reply_drafts: per store, off until someone switches
 *   it on. No question goes to Claude before that.
 * - store_reply_drafts: each draft next to what a person then sent, so the
 *   topics whose drafts need no corrections can be counted. The buyer's own
 *   words are not kept.
 */
export class StoreReplyDrafts1796000000000 implements MigrationInterface {
  name = 'StoreReplyDrafts1796000000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE store_message_settings ADD COLUMN reply_drafts boolean NOT NULL DEFAULT false`,
    );
    await q.query(`
      CREATE TABLE store_reply_drafts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        message_id varchar(30) NOT NULL,
        item_id varchar(30) NULL,
        topic varchar(20) NOT NULL,
        needs_person boolean NOT NULL,
        reason text NULL,
        missing text NULL,
        body text NULL,
        translation text NULL,
        check_numbers text[] NOT NULL DEFAULT '{}',
        requested_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        sent_body text NULL,
        sent_at timestamptz NULL,
        sent_by uuid NULL REFERENCES users(id) ON DELETE SET NULL
      )`);
    await q.query(
      `CREATE INDEX idx_srd_message ON store_reply_drafts (store_id, message_id, created_at DESC)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE store_reply_drafts`);
    await q.query(
      `ALTER TABLE store_message_settings DROP COLUMN reply_drafts`,
    );
  }
}
