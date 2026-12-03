import { MigrationInterface, QueryRunner } from 'typeorm';

/** Publish Studio runs may skip the AI check (2026-12-03). */
export class FashionStudioSkipAi1792600000000 implements MigrationInterface {
  name = 'FashionStudioSkipAi1792600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "fashion_publish_batches" ADD COLUMN IF NOT EXISTS "skip_ai" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "fashion_publish_batches" DROP COLUMN IF EXISTS "skip_ai"`,
    );
  }
}
