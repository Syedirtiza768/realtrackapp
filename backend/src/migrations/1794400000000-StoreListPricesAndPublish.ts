import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store lists, release 2 (docs/product/store-lists.md): prices per store and
 * publishing from the list.
 *
 * - store_price_rules: one rule per store, applied by the listing builder.
 * - store_list_items: the PIM price a typed store price was set against, the
 *   last ready check, the last publish and the last price sent to eBay. The
 *   typed price itself lives in listing_store_overrides.price_override, which
 *   publishing already reads.
 */
export class StoreListPricesAndPublish1794400000000 implements MigrationInterface {
  name = 'StoreListPricesAndPublish1794400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_price_rules (
        store_id uuid PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
        percent numeric(7,2) NOT NULL DEFAULT 0,
        amount numeric(12,2) NOT NULL DEFAULT 0,
        rounding varchar(8) NOT NULL DEFAULT 'none' CHECK (rounding IN ('none','0.99','0.95','whole')),
        minimum numeric(12,2) NULL,
        updated_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`
      ALTER TABLE store_list_items
        ADD COLUMN IF NOT EXISTS price_set_against numeric(12,2) NULL,
        ADD COLUMN IF NOT EXISTS check_status varchar(12) NULL CHECK (check_status IN ('ready','blocked')),
        ADD COLUMN IF NOT EXISTS check_errors jsonb NULL,
        ADD COLUMN IF NOT EXISTS checked_at timestamptz NULL,
        ADD COLUMN IF NOT EXISTS publish_status varchar(12) NOT NULL DEFAULT 'none' CHECK (publish_status IN ('none','queued','failed')),
        ADD COLUMN IF NOT EXISTS publish_job_id uuid NULL,
        ADD COLUMN IF NOT EXISTS publish_error text NULL,
        ADD COLUMN IF NOT EXISTS publish_at timestamptz NULL,
        ADD COLUMN IF NOT EXISTS price_send_status varchar(12) NOT NULL DEFAULT 'none' CHECK (price_send_status IN ('none','queued','failed')),
        ADD COLUMN IF NOT EXISTS price_send_error text NULL,
        ADD COLUMN IF NOT EXISTS price_send_at timestamptz NULL`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_sli_publishing ON store_list_items (store_id) WHERE publish_status = 'queued'`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_sli_publishing`);
    await q.query(`
      ALTER TABLE store_list_items
        DROP COLUMN IF EXISTS price_set_against, DROP COLUMN IF EXISTS check_status,
        DROP COLUMN IF EXISTS check_errors, DROP COLUMN IF EXISTS checked_at,
        DROP COLUMN IF EXISTS publish_status, DROP COLUMN IF EXISTS publish_job_id,
        DROP COLUMN IF EXISTS publish_error, DROP COLUMN IF EXISTS publish_at,
        DROP COLUMN IF EXISTS price_send_status, DROP COLUMN IF EXISTS price_send_error,
        DROP COLUMN IF EXISTS price_send_at`);
    await q.query(`DROP TABLE IF EXISTS store_price_rules`);
  }
}
