import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * New Fashion orders on the warehouses' own Google Sheets, and tracking numbers
 * read back from them (docs/product/warehouse-orders.md).
 *
 * - warehouse_order_sheets: one order sheet per warehouse. Off until someone
 *   switches it on.
 * - warehouse_order_lines: where each order line is on its way to the warehouse
 *   and back. The buyer's name and address are never kept here.
 */
export class WarehouseOrders1796200000000 implements MigrationInterface {
  name = 'WarehouseOrders1796200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE warehouse_order_sheets (
        warehouse_id uuid PRIMARY KEY REFERENCES warehouses(id) ON DELETE CASCADE,
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        mode varchar(4) NOT NULL DEFAULT 'off' CHECK (mode IN ('off','test','on')),
        spreadsheet_id varchar(120) NOT NULL,
        spreadsheet_title text NULL,
        tab varchar(120) NOT NULL,
        auto_tracking boolean NOT NULL DEFAULT false,
        started_at timestamptz NULL,
        read_at timestamptz NULL,
        error text NULL,
        updated_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (spreadsheet_id, tab)
      )`);
    await q.query(`
      CREATE TABLE warehouse_order_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        order_item_id uuid NOT NULL UNIQUE REFERENCES order_items(id) ON DELETE CASCADE,
        warehouse_id uuid NULL REFERENCES warehouses(id) ON DELETE SET NULL,
        status varchar(12) NOT NULL CHECK (status IN
          ('choose','test','queued','writing','on_sheet','problem','to_confirm','stop','sent','closed')),
        box varchar(40) NULL,
        added_by varchar(4) NULL CHECK (added_by IN ('omni','hand')),
        added_at timestamptz NULL,
        sheet_row int NULL,
        tracking_number varchar(80) NULL,
        carrier varchar(60) NULL,
        reason text NULL,
        told_at timestamptz NULL,
        sent_at timestamptz NULL,
        sent_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX idx_wol_open ON warehouse_order_lines (organization_id, status) WHERE status NOT IN ('sent','closed')`,
    );
    await q.query(
      `CREATE INDEX idx_wol_order ON warehouse_order_lines (order_id)`,
    );
    await q.query(
      `CREATE INDEX idx_wol_recent ON warehouse_order_lines (organization_id, updated_at DESC)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE warehouse_order_lines`);
    await q.query(`DROP TABLE warehouse_order_sheets`);
  }
}
