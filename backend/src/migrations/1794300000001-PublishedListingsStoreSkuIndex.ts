import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets store lists find a store's active listings by SKU from the index alone.
 * ebay_published_listings holds about 1.8M wide rows on production; on
 * 2026-12-21 matching the largest store (240k active listings) to the
 * catalogue without this index passed a 45 s timeout.
 *
 * CREATE INDEX CONCURRENTLY cannot run inside a transaction, so this
 * migration opts out; writes to the table are not blocked.
 */
export class PublishedListingsStoreSkuIndex1794300000001 implements MigrationInterface {
  name = 'PublishedListingsStoreSkuIndex1794300000001';

  public readonly transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_epl_store_sku_active
      ON ebay_published_listings (store_id, sku)
      INCLUDE (ebay_item_id, price, currency, quantity_available)
      WHERE listing_status = 'active'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX CONCURRENTLY IF EXISTS idx_epl_store_sku_active`,
    );
  }
}
