import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Publish Studio create-or-update (2026-12-03): a run creates the listings
 * that are not on the store and updates the ones that are. `on_existing` says
 * whether live listings are updated, `update_fields` which parts are sent, and
 * each item records what was done (`action`) and what changed (`changes`).
 */
export class FashionStudioUpsert1792500000000 implements MigrationInterface {
  name = 'FashionStudioUpsert1792500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        ADD COLUMN IF NOT EXISTS "on_existing" varchar(8) NOT NULL DEFAULT 'skip',
        ADD COLUMN IF NOT EXISTS "update_fields" text[] NOT NULL DEFAULT '{}'
    `);
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batch_items"
        ADD COLUMN IF NOT EXISTS "action" varchar(8),
        ADD COLUMN IF NOT EXISTS "changes" jsonb
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batch_items"
        DROP COLUMN IF EXISTS "changes",
        DROP COLUMN IF EXISTS "action"
    `);
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        DROP COLUMN IF EXISTS "update_fields",
        DROP COLUMN IF EXISTS "on_existing"
    `);
  }
}
