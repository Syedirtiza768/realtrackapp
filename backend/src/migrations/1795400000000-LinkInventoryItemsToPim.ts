import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Links a warehouse item to its PIM product, so PIM can become the stock
 * master (docs/decisions.md, 2026-12-22). Adds an empty column; rows are linked
 * later through POST /api/stock/pim-link. PIM products have no organization,
 * so each workspace may link a product once.
 */
export class LinkInventoryItemsToPim1795400000000 implements MigrationInterface {
  name = 'LinkInventoryItemsToPim1795400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE inventory_items
        ADD COLUMN IF NOT EXISTS pim_product_id bigint
          REFERENCES pim_products(id) ON DELETE SET NULL
    `);
    await q.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ii_org_pim_product
        ON inventory_items (organization_id, pim_product_id)
        WHERE pim_product_id IS NOT NULL
    `);
    // For ON DELETE SET NULL, which looks items up by product alone.
    await q.query(`
      CREATE INDEX IF NOT EXISTS idx_ii_pim_product
        ON inventory_items (pim_product_id)
        WHERE pim_product_id IS NOT NULL
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_ii_pim_product`);
    await q.query(`DROP INDEX IF EXISTS uq_ii_org_pim_product`);
    await q.query(
      `ALTER TABLE inventory_items DROP COLUMN IF EXISTS pim_product_id`,
    );
  }
}
