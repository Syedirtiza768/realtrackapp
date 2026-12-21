import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Shared PIM stock: a live eBay sale takes its quantity off
 * catalog_products.quantity once (docs/product/store-lists.md, rule 8).
 *
 * One row per order line is what makes it once: a repeated or retried
 * `order.new` finds its row and does nothing. New table only.
 */
export class CatalogSaleDeductions1795300000000 implements MigrationInterface {
  name = 'CatalogSaleDeductions1795300000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS catalog_sale_deductions (
        order_item_id uuid PRIMARY KEY,
        catalog_product_id uuid NOT NULL,
        sku varchar(100) NOT NULL,
        qty integer NOT NULL,
        quantity_before integer NOT NULL,
        quantity_after integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_catalog_sale_deductions_product ON catalog_sale_deductions (catalog_product_id)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS catalog_sale_deductions`);
  }
}
