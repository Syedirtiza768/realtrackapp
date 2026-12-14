import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Index for the catalogue "SKU list" filter (pasted or uploaded SKUs), which
 * matches `lower(sku) = ANY(:skus)` inside one organisation and vertical.
 *
 * Without it every fashion row is read and compared: on production on
 * 2026-12-14 a 5,848-SKU list (the Karachi sheet) took about 8.4 s, and
 * about 4.9 s even as a hash join, because the 23k matching rows sit in
 * 13.5k heap pages. With the index each SKU is a direct lookup.
 *
 * CREATE INDEX CONCURRENTLY cannot run inside a transaction, so this
 * migration opts out; writes to catalog_products are not blocked.
 */
export class CatalogProductsLowerSkuIndex1793610000000 implements MigrationInterface {
  name = 'CatalogProductsLowerSkuIndex1793610000000';

  public readonly transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_catalog_products_org_vertical_lower_sku
      ON catalog_products (organization_id, vertical, lower(sku))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX CONCURRENTLY IF EXISTS idx_catalog_products_org_vertical_lower_sku`,
    );
  }
}
