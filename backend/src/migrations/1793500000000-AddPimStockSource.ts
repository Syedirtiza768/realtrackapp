import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Business stock bucket of each PIM product (New vendor, AKAA Own Stock,
 * Blackline Owned Used, 600-car inventory), shown by the Source picker.
 *
 * Production already has this column: it was added by hand and filled by rule
 * on 2026-12-14. IF NOT EXISTS makes this a no-op there and records the step in
 * the migration history. Rows are not touched here.
 */
export class AddPimStockSource1793500000000 implements MigrationInterface {
  name = 'AddPimStockSource1793500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      SET LOCAL lock_timeout = '5s';
      ALTER TABLE pim_products ADD COLUMN IF NOT EXISTS stock_source varchar(40);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE pim_products DROP COLUMN IF EXISTS stock_source;
    `);
  }
}
