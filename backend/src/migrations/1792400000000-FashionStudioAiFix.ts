import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Publish Studio AI fixer (2026-12-01): a run can let Claude answer the
 * issues it raised (set a value, or confirm a note) instead of waiting for a
 * person. `ai_fix` turns it on for a run; `ai_fix_round` counts the automatic
 * follow-up re-checks so a run cannot loop; `ai_fixed` marks the rows whose
 * listing the AI changed in that run (they are re-checked automatically).
 */
export class FashionStudioAiFix1792400000000 implements MigrationInterface {
  name = 'FashionStudioAiFix1792400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        ADD COLUMN IF NOT EXISTS "ai_fix" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "ai_fix_round" integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batch_items"
        ADD COLUMN IF NOT EXISTS "ai_fixed" boolean NOT NULL DEFAULT false
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "fashion_publish_batch_items" DROP COLUMN IF EXISTS "ai_fixed"`,
    );
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        DROP COLUMN IF EXISTS "ai_fix_round",
        DROP COLUMN IF EXISTS "ai_fix"
    `);
  }
}
