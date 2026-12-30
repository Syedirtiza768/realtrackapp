import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `removeNewConditionImages` looks up the shared New-condition cards with
 * `source_url ILIKE '%/new-condition-listing-images/%'`, which scanned the whole
 * table. A partial index on exactly that predicate holds only those few rows.
 * Production already has it (created by hand on 2026-12-30).
 */
export class HostedImageNewConditionIndex1796400000000
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ebay_hosted_images_new_condition
      ON ebay_hosted_images (id)
      WHERE source_url ILIKE '%/new-condition-listing-images/%'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_ebay_hosted_images_new_condition',
    );
  }
}
