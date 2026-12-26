import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Warehouse sheets: item locations that come from a warehouse's own stock sheet
 * (Fashion). See docs/architecture/WAREHOUSE_INVENTORY.md § 10b.
 *
 * - sku_key: the SKU with every run of spaces and signs turned into one "-", so
 *   "FA25 -5511" on a sheet, "FA25-5511" in the catalogue and the SKU of an order
 *   find each other. Matches skuKey() in stock/warehouse-sheet.util.ts.
 * - sales_from: only orders from this moment on are taken off the row's quantity
 *   (null = every order Omni knows).
 *
 * item_locations is small or empty wherever this runs first, so the rewrite the
 * generated column needs is short.
 */
export class WarehouseSheets1796100000000 implements MigrationInterface {
  name = 'WarehouseSheets1796100000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`
      ALTER TABLE "item_locations"
        ADD COLUMN IF NOT EXISTS "sales_from" timestamptz,
        ADD COLUMN IF NOT EXISTS "sku_key" text GENERATED ALWAYS AS
          (btrim(regexp_replace(upper("sku"), '[^A-Z0-9]+', '-', 'g'), '-')) STORED`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_il_org_sku_key" ON "item_locations" ("organization_id", "sku_key")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_il_org_sku_key"`);
    await q.query(
      `ALTER TABLE "item_locations" DROP COLUMN IF EXISTS "sku_key", DROP COLUMN IF EXISTS "sales_from"`,
    );
  }
}
