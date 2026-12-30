import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes behind the slowest pages found on production on 2026-12-30.
 *
 * - `idx_catalog_fashion_visible`: every Fashion catalogue query checks two flags
 *   inside `vertical_attributes`, which made Postgres read that large JSON value
 *   for every Fashion row (15-27 s from disk). Created by hand on production on
 *   2026-12-30 for the releases that still check the flags row by row.
 * - `idx_catalog_fashion_hidden`: only the rows the catalogue hides. The predicate
 *   must stay identical to the one in `CatalogWorkspaceService.baseQuery`.
 * - `idx_catalog_fashion_intake_batch`: the intake batch list groups by a value in
 *   the same JSON.
 * - `idx_epl_overview_active`: covers the hourly all-verticals snapshot, which read
 *   about 530,000 single pages from the 4 GB listing mirror (about 3 minutes).
 */
export class PageLoadIndexes1796500000000 implements MigrationInterface {
  // CREATE INDEX CONCURRENTLY cannot run inside a transaction.
  public readonly transaction = false;

  private readonly indexes: Array<{ name: string; definition: string }> = [
    {
      name: 'idx_catalog_fashion_visible',
      definition: `ON catalog_products (organization_id, vertical, "createdAt" DESC, id)
        INCLUDE (team_id, vertical_validation_status)
        WHERE vertical = 'fashion'
          AND (COALESCE(vertical_attributes->>'_intakeSource', '') <> 'capture'
            OR COALESCE(vertical_attributes->>'_catalogAdded', 'true') = 'true')`,
    },
    {
      name: 'idx_catalog_fashion_hidden',
      definition: `ON catalog_products (organization_id, id)
        WHERE vertical = 'fashion'
          AND COALESCE(vertical_attributes->>'_intakeSource', '') = 'capture'
          AND COALESCE(vertical_attributes->>'_catalogAdded', 'true') <> 'true'`,
    },
    {
      name: 'idx_catalog_fashion_intake_batch',
      definition: `ON catalog_products (organization_id, (vertical_attributes->>'_intakeBatch'), "createdAt")
        WHERE vertical = 'fashion'`,
    },
    {
      name: 'idx_epl_overview_active',
      definition: `ON ebay_published_listings (store_id)
        INCLUDE (listing_url, currency, marketplace_id, price, quantity_available, last_synced_at)
        WHERE listing_status = 'active' AND is_test_listing = false AND store_id IS NOT NULL`,
    },
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const { name, definition } of this.indexes) {
      // An interrupted concurrent build leaves an invalid index of the same name.
      const invalid = (await queryRunner.query(
        `SELECT 1 FROM pg_index WHERE indexrelid = to_regclass($1) AND NOT indisvalid`,
        [name],
      )) as unknown[];
      if (invalid.length)
        await queryRunner.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
      await queryRunner.query(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ${definition}`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const { name } of this.indexes)
      await queryRunner.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
  }
}
