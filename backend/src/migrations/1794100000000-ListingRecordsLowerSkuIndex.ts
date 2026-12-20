import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Index for the Catalog search's whole-SKU fast path
 * (`LOWER("customLabelSku") = LOWER(:q)` and `LIKE LOWER(:qPrefix)`).
 *
 * Without it a SKU lookup reads every listing row. On production on
 * 2026-12-20 a full-SKU search (BMW-X5-4619-EN-H) ran the fuzzy title/SKU
 * scan over all ~102k rows three times at once (list, facets, suggestions)
 * and took 42 s while the server was busy. text_pattern_ops lets the same
 * index serve both the equality and the prefix match.
 *
 * CREATE INDEX CONCURRENTLY cannot run inside a transaction, so this
 * migration opts out; writes to listing_records are not blocked.
 */
export class ListingRecordsLowerSkuIndex1794100000000 implements MigrationInterface {
  name = 'ListingRecordsLowerSkuIndex1794100000000';

  public readonly transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_listing_records_lower_sku
      ON listing_records (lower("customLabelSku") text_pattern_ops)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX CONCURRENTLY IF EXISTS idx_listing_records_lower_sku`,
    );
  }
}
