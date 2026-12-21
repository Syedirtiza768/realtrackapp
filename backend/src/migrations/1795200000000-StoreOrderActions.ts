import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store workspace, release B (docs/product/store-workspace.md): orders and
 * returns.
 *
 * - store_order_actions: every shipment, cancellation, refund and answer sent
 *   to eBay from the store page, who sent it and what eBay said.
 * - orders.ship_by: the date eBay expects the parcel to be sent.
 */
export class StoreOrderActions1795200000000 implements MigrationInterface {
  name = 'StoreOrderActions1795200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_order_actions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        subject varchar(120) NOT NULL,
        external_order_id varchar(100) NULL,
        action varchar(30) NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}',
        status varchar(12) NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed','unknown')),
        result text NULL,
        requested_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz NULL
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_soa_store_subject ON store_order_actions (store_id, subject, created_at DESC)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_soa_store_order ON store_order_actions (store_id, external_order_id) WHERE external_order_id IS NOT NULL`,
    );
    // One action at a time per order or return, so a double click or a
    // colleague can't refund twice.
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_soa_running ON store_order_actions (store_id, subject) WHERE status = 'running'`,
    );
    await q.query(
      `ALTER TABLE orders ADD COLUMN IF NOT EXISTS ship_by timestamptz NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE orders DROP COLUMN IF EXISTS ship_by`);
    await q.query(`DROP TABLE IF EXISTS store_order_actions`);
  }
}
