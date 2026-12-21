import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PIM stock sources and vendors, edited in the app (docs/product/pim.md).
 *
 * - pim_stock_sources: the business sources of the Source picker. The five
 *   seeded ones are locked: the daily catalogue sync writes their names, so
 *   they cannot be renamed or deleted. Staff add further sources freely.
 * - pim_stock_vendors: the vendors under one source ("which new vendor,
 *   which used vendor"). A vendor name is unique within its source.
 * - pim_products.stock_vendor: the vendor of a product. Like stock_source it
 *   holds the NAME, so a rename rewrites the products in one transaction.
 *
 * No product is changed: every vendor is empty until staff assign it, and
 * the existing stock_source values keep matching the seeded names.
 */
export class PimStockSourcesAndVendors1795000000000 implements MigrationInterface {
  name = 'PimStockSourcesAndVendors1795000000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS pim_stock_sources (
        id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name varchar(40) NOT NULL,
        sort_order int NOT NULL DEFAULT 0,
        locked boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_pim_stock_sources_name ON pim_stock_sources (lower(name))`,
    );
    await q.query(`
      CREATE TABLE IF NOT EXISTS pim_stock_vendors (
        id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        source_id int NOT NULL REFERENCES pim_stock_sources(id) ON DELETE RESTRICT,
        name varchar(120) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_pim_stock_vendors_name ON pim_stock_vendors (source_id, lower(name))`,
    );
    await q.query(`
      INSERT INTO pim_stock_sources (name, sort_order, locked) VALUES
        ('New vendor', 10, true),
        ('Used vendor', 20, true),
        ('AKAA Own Stock', 30, true),
        ('Blackline Owned Used', 40, true),
        ('600-car inventory', 50, true)
      ON CONFLICT DO NOTHING`);
    await q.query(
      `ALTER TABLE pim_products ADD COLUMN IF NOT EXISTS stock_vendor varchar(120)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_pim_products_stock_vendor ON pim_products (stock_source, stock_vendor)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE pim_products DROP COLUMN IF EXISTS stock_vendor`);
    await q.query(`DROP TABLE IF EXISTS pim_stock_vendors`);
    await q.query(`DROP TABLE IF EXISTS pim_stock_sources`);
  }
}
