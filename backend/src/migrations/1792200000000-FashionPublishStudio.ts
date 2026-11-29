import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fashion Publish Studio (2026-11-29): explicit-SKU studio runs on the batch
 * tables, one stored Claude enrichment per canonical, and AI approvals marked
 * apart from human ones.
 */
export class FashionPublishStudio1792200000000 implements MigrationInterface {
  name = 'FashionPublishStudio1792200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fashion_enrichments" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "catalog_product_id" uuid NOT NULL,
        "fingerprint" varchar(64) NOT NULL,
        "applied_fingerprint" varchar(64),
        "prompt_version" varchar(40) NOT NULL,
        "model" varchar(60) NOT NULL,
        "status" varchar(12) NOT NULL,
        "verdict" varchar(12),
        "confidence" varchar(8),
        "output" jsonb,
        "citations" jsonb NOT NULL DEFAULT '[]',
        "usage" jsonb,
        "error" text,
        "applied_fields" text[] NOT NULL DEFAULT '{}',
        "before_values" jsonb,
        "applied_at" timestamptz,
        "batch_id" uuid,
        "created_by_user_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fe_product_created" ON "fashion_enrichments" ("catalog_product_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fe_product_fingerprint" ON "fashion_enrichments" ("catalog_product_id", "fingerprint")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fe_product_applied_fingerprint" ON "fashion_enrichments" ("catalog_product_id", "applied_fingerprint")`,
    );

    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        ADD COLUMN IF NOT EXISTS "mode" varchar(16) NOT NULL DEFAULT 'next_n',
        ADD COLUMN IF NOT EXISTS "update_live_product_ids" uuid[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS "parent_batch_id" uuid
    `);
    await queryRunner.query(`
      ALTER TABLE "fashion_listing_pipeline"
        ADD COLUMN IF NOT EXISTS "enrichment_id" uuid,
        ADD COLUMN IF NOT EXISTS "live_snapshot" jsonb
    `);
    await queryRunner.query(`
      ALTER TABLE "fashion_reviews"
        ADD COLUMN IF NOT EXISTS "approval_source" varchar(16) NOT NULL DEFAULT 'human'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "fashion_reviews" DROP COLUMN IF EXISTS "approval_source"`,
    );
    await queryRunner.query(`
      ALTER TABLE "fashion_listing_pipeline"
        DROP COLUMN IF EXISTS "live_snapshot",
        DROP COLUMN IF EXISTS "enrichment_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "fashion_publish_batches"
        DROP COLUMN IF EXISTS "parent_batch_id",
        DROP COLUMN IF EXISTS "update_live_product_ids",
        DROP COLUMN IF EXISTS "mode"
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "fashion_enrichments"`);
  }
}
