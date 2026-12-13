import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PIM sources and fitment (2026-12-13).
 *
 * The PIM export lacks fitment, condition and most photos for many products,
 * while Omni Core already holds them: the catalogue (`catalog_products`), the
 * synced eBay listings (`ebay_published_listings`, 102,447 of the 103,469 PIM
 * SKUs) and listing records with their `part_fitments`. The source sync
 * (`backend/src/pim/pim-sources.ts`) copies what matches by SKU into:
 *
 * - `pim_product_sources`: one row per product and source with the values
 *   the enrichment rules compare against (condition, photos, specifics,
 *   category, description, fitment count).
 * - `pim_product_fitments`: the vehicles a product fits, as year ranges per
 *   make / model / trim / engine (about 2.4 million year rows collapse to a
 *   fraction of that).
 *
 * `pim_products` gets fitment summary columns for filters and scoring.
 * New objects only; nothing existing changes.
 */
export class PimProductSources1793200000000 implements MigrationInterface {
  name = 'PimProductSources1793200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_product_sources" (
        "product_id" bigint NOT NULL REFERENCES "pim_products" ("id") ON DELETE CASCADE,
        "source" varchar(16) NOT NULL,
        "ref" text,
        "marketplace" varchar(20),
        "listings" int NOT NULL DEFAULT 0,
        "live_listings" int NOT NULL DEFAULT 0,
        "brand" text,
        "mpn" text,
        "item_condition" varchar(16),
        "condition_raw" text,
        "category_id" varchar(20),
        "category_name" text,
        "images" jsonb NOT NULL DEFAULT '[]',
        "image_count" smallint NOT NULL DEFAULT 0,
        "specifics" jsonb NOT NULL DEFAULT '{}',
        "specifics_count" smallint NOT NULL DEFAULT 0,
        "description_text" text,
        "fitment_count" int NOT NULL DEFAULT 0,
        "synced_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("product_id", "source")
      )`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_product_fitments" (
        "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        "product_id" bigint NOT NULL REFERENCES "pim_products" ("id") ON DELETE CASCADE,
        "year_from" smallint NOT NULL,
        "year_to" smallint NOT NULL,
        "make" text NOT NULL,
        "model" text NOT NULL,
        "trim" text NOT NULL DEFAULT '',
        "engine" text NOT NULL DEFAULT '',
        "source" varchar(16) NOT NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_pim_fitments_product" ON "pim_product_fitments" ("product_id", "year_from", "year_to")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_pim_fitments_vehicle" ON "pim_product_fitments" (lower("make"), lower("model"), "year_from")`,
    );

    await queryRunner.query(`
      ALTER TABLE "pim_products"
        ADD COLUMN IF NOT EXISTS "fitment_count" int NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "fitment_year_from" smallint,
        ADD COLUMN IF NOT EXISTS "fitment_year_to" smallint,
        ADD COLUMN IF NOT EXISTS "fitment_makes" text[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS "live_listings" int NOT NULL DEFAULT 0`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "pim_products"
        DROP COLUMN IF EXISTS "live_listings",
        DROP COLUMN IF EXISTS "fitment_makes",
        DROP COLUMN IF EXISTS "fitment_year_to",
        DROP COLUMN IF EXISTS "fitment_year_from",
        DROP COLUMN IF EXISTS "fitment_count"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_product_fitments"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_product_sources"`);
  }
}
