import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Automatic messages to buyers (docs/product/auto-messages.md).
 *
 * - store_message_settings: per store off, test run or on. Without a row a
 *   store is off, so nothing is sent until someone switches it on.
 * - store_message_rules: what is sent, how long after which event.
 * - store_messages: one row per order and rule, so a message can never go out
 *   twice; also the record of what was sent and what eBay said.
 * - orders / order_items: when Omni last asked eBay about a parcel, and the
 *   sale number eBay's feedback page needs.
 */
export class StoreAutoMessages1795900000000 implements MigrationInterface {
  name = 'StoreAutoMessages1795900000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE store_message_settings (
        store_id uuid PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        mode varchar(8) NOT NULL DEFAULT 'off' CHECK (mode IN ('off','test','on')),
        started_at timestamptz NULL,
        updated_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`
      CREATE TABLE store_message_rules (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name varchar(80) NOT NULL,
        trigger varchar(12) NOT NULL CHECK (trigger IN ('sold','shipped','delivered')),
        delay_minutes int NOT NULL CHECK (delay_minutes BETWEEN 0 AND 43200),
        subject varchar(200) NOT NULL,
        body text NOT NULL,
        enabled boolean NOT NULL DEFAULT true,
        active_from timestamptz NOT NULL DEFAULT now(),
        archived_at timestamptz NULL,
        updated_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX idx_smr_store ON store_message_rules (store_id) WHERE archived_at IS NULL`,
    );
    await q.query(`
      CREATE TABLE store_messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        rule_id uuid NOT NULL REFERENCES store_message_rules(id) ON DELETE CASCADE,
        order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        test boolean NOT NULL,
        status varchar(10) NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','waiting','sending','sent','failed','unknown','skipped','test')),
        wait_for varchar(16) NULL,
        reason text NULL,
        subject varchar(200) NULL,
        body text NULL,
        due_at timestamptz NOT NULL,
        sent_at timestamptz NULL,
        acted_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_store_message UNIQUE (order_id, rule_id)
      )`);
    await q.query(
      `CREATE INDEX idx_sm_open ON store_messages (due_at) WHERE status IN ('queued','waiting','sending')`,
    );
    await q.query(
      `CREATE INDEX idx_sm_store ON store_messages (store_id, updated_at DESC)`,
    );
    await q.query(
      `ALTER TABLE orders ADD COLUMN shipment_checked_at timestamptz NULL, ADD COLUMN delivery_checked_at timestamptz NULL`,
    );
    await q.query(
      `ALTER TABLE order_items ADD COLUMN transaction_id varchar(30) NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE order_items DROP COLUMN transaction_id`);
    await q.query(
      `ALTER TABLE orders DROP COLUMN delivery_checked_at, DROP COLUMN shipment_checked_at`,
    );
    await q.query(`DROP TABLE store_messages`);
    await q.query(`DROP TABLE store_message_rules`);
    await q.query(`DROP TABLE store_message_settings`);
  }
}
