import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fast filtering of one store's live listings (docs/product/store-workspace.md).
 *
 * The rows are wide and the largest store has 240,854 active listings: on
 * production (2026-12-21) counting them took 19 s and a title search passed
 * 25 s, nearly all of it reading full rows from disk. This index holds every
 * column the store page filters or sorts on, so those questions are answered
 * from the index alone.
 *
 * That only works for rows VACUUM has marked visible. With the default
 * settings the table was cleaned after about 350,000 changed rows; now after
 * about 35,000.
 */
export class PublishedListingsStoreWorkspaceIndex1794900000001 implements MigrationInterface {
  name = 'PublishedListingsStoreWorkspaceIndex1794900000001';
  // CREATE INDEX CONCURRENTLY cannot run inside a transaction.
  transaction = false;

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_epl_store_workspace
      ON ebay_published_listings (store_id, listing_status, sku, id)
      INCLUDE (ebay_item_id, title, price, quantity_available, quantity_sold, category_id, category_name, ebay_start_time)
    `);
    await q.query(
      `ALTER TABLE ebay_published_listings SET (autovacuum_vacuum_scale_factor = 0.02)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE ebay_published_listings RESET (autovacuum_vacuum_scale_factor)`,
    );
    await q.query(`DROP INDEX CONCURRENTLY IF EXISTS idx_epl_store_workspace`);
  }
}
