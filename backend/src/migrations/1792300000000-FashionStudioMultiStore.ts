import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Publish Studio multi-store runs (2026-11-30): one run covers several
 * store + marketplace targets, each with its own shipping, payment and
 * return policy. Targets run one after another (a listing is in one active
 * batch at a time), so later targets wait with status `waiting` and start
 * when the previous one completes.
 */
export class FashionStudioMultiStore1792300000000 implements MigrationInterface {
  name = 'FashionStudioMultiStore1792300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        ADD COLUMN IF NOT EXISTS "run_group_id" uuid,
        ADD COLUMN IF NOT EXISTS "next_batch_id" uuid,
        ADD COLUMN IF NOT EXISTS "policy_overrides" jsonb NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS "requested_product_ids" uuid[] NOT NULL DEFAULT '{}'
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fpb_run_group" ON "fashion_publish_batches" ("run_group_id") WHERE "run_group_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_fpb_run_group"`);
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        DROP COLUMN IF EXISTS "requested_product_ids",
        DROP COLUMN IF EXISTS "policy_overrides",
        DROP COLUMN IF EXISTS "next_batch_id",
        DROP COLUMN IF EXISTS "run_group_id"
    `);
  }
}
