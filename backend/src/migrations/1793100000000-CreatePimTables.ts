import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Product Information Management (PIM), 2026-12-13.
 *
 * Holds the product master loaded from a PIM export (`pim_products.json`, one
 * product per SKU) in a form built for search and for analysis:
 *
 * - `pim_products`: one narrow row per SKU. The 2.5 GB of description HTML in
 *   the export is not stored. The importer keeps the product-specific text
 *   (`description_text`), a fingerprint of the store template
 *   (`description_template`) and policy flags (`description_flags`).
 * - `pim_product_part_numbers`: every part number of a product, normalized to
 *   upper-case letters and digits, so `A 202 626 07 11` finds `A2026260711`
 *   and the same part listed under several SKUs can be grouped.
 * - `pim_product_specifics`: item specifics as rows with canonical English
 *   names, for coverage and gap analysis per category.
 * - `pim_product_issues`: one row per finding of the analysis (gap, anomaly
 *   or eBay check). `pim_products.issue_codes` repeats the codes for filters.
 * - `pim_enrichment_suggestions`: proposed values, applied only on request.
 * - `pim_analysis_runs.summary`: the precomputed digest that the overview
 *   page and AI tools read instead of scanning products.
 *
 * The search document (`search_tsv`, `search_text`) is kept by a trigger that
 * only fires when a searched column is written, so the analysis can update
 * scores for every row without rebuilding it.
 *
 * All statements create new objects. Nothing existing is altered.
 */
export class CreatePimTables1793100000000 implements MigrationInterface {
  name = 'CreatePimTables1793100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_import_batches" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "file_name" text NOT NULL,
        "file_size" bigint,
        "status" varchar(16) NOT NULL,
        "rows_read" int NOT NULL DEFAULT 0,
        "rows_upserted" int NOT NULL DEFAULT 0,
        "rows_skipped" int NOT NULL DEFAULT 0,
        "rows_removed" int NOT NULL DEFAULT 0,
        "stats" jsonb,
        "error" text,
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "finished_at" timestamptz
      )`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_products" (
        "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        "sku" text NOT NULL,
        "title" text NOT NULL,
        "brand" text,
        "mpn" text,
        "car_make" text,
        "category_id" varchar(20),
        "category_name" text,
        "category_leaf" text,
        "category_root" text,
        "category_depth" smallint NOT NULL DEFAULT 0,
        "price" numeric(12,2),
        "currency" varchar(3),
        "quantity" int NOT NULL DEFAULT 0,
        "images" jsonb NOT NULL DEFAULT '[]',
        "image_count" smallint NOT NULL DEFAULT 0,
        "image_hosts" text[] NOT NULL DEFAULT '{}',
        "specifics" jsonb NOT NULL DEFAULT '{}',
        "specifics_count" smallint NOT NULL DEFAULT 0,
        "source" varchar(32),
        "enrichment_source" varchar(64),
        "source_created_at" timestamptz,
        "source_updated_at" timestamptz,
        "description_text" text,
        "description_kind" varchar(8) NOT NULL DEFAULT 'empty',
        "description_template" varchar(8),
        "description_len" int NOT NULL DEFAULT 0,
        "description_unique_len" int NOT NULL DEFAULT 0,
        "description_flags" text[] NOT NULL DEFAULT '{}',
        "part_type" text,
        "part_type_basis" varchar(8),
        "placement" text,
        "placement_basis" varchar(8),
        "country_of_origin" text,
        "item_condition" varchar(16),
        "condition_basis" varchar(8),
        "make" text,
        "year_from" smallint,
        "year_to" smallint,
        "vin" text,
        "donor_id" text,
        "locale" varchar(8) NOT NULL DEFAULT 'en',
        "part_numbers" text[] NOT NULL DEFAULT '{}',
        "primary_part_number" text,
        "quality_score" smallint,
        "ebay_status" varchar(12),
        "issue_codes" text[] NOT NULL DEFAULT '{}',
        "issue_count" smallint NOT NULL DEFAULT 0,
        "blocker_count" smallint NOT NULL DEFAULT 0,
        "enriched" jsonb NOT NULL DEFAULT '{}',
        "search_tsv" tsvector,
        "search_text" text,
        "batch_id" uuid,
        "imported_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_pim_products_sku" UNIQUE ("sku")
      )`);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pim_products_search_update()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $function$
      DECLARE
        spec_values text;
      BEGIN
        SELECT string_agg(v, ' ') INTO spec_values
        FROM jsonb_each(coalesce(NEW.specifics, '{}'::jsonb)) AS e(k, vals),
             jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(e.vals) = 'array' THEN e.vals ELSE '[]'::jsonb END
             ) AS v;
        NEW.search_tsv :=
          setweight(to_tsvector('simple',
            concat_ws(' ', NEW.sku, array_to_string(NEW.part_numbers, ' '))), 'A') ||
          setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A') ||
          setweight(to_tsvector('english', concat_ws(' ', NEW.brand, NEW.make,
            NEW.car_make, NEW.part_type, NEW.category_leaf, NEW.mpn)), 'B') ||
          setweight(to_tsvector('english', left(coalesce(spec_values, ''), 4000)), 'C') ||
          setweight(to_tsvector('english',
            left(coalesce(NEW.description_text, ''), 4000)), 'D');
        NEW.search_text := lower(concat_ws(' ', NEW.sku, NEW.title, NEW.brand, NEW.mpn));
        RETURN NEW;
      END;
      $function$`);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_pim_products_search ON pim_products`,
    );
    await queryRunner.query(`
      CREATE TRIGGER trg_pim_products_search
      BEFORE INSERT OR UPDATE OF sku, title, brand, mpn, car_make, make,
        part_type, category_leaf, specifics, description_text, part_numbers
      ON pim_products
      FOR EACH ROW EXECUTE FUNCTION pim_products_search_update()`);

    for (const sql of [
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_tsv" ON "pim_products" USING gin ("search_tsv")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_trgm" ON "pim_products" USING gin ("search_text" gin_trgm_ops)`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_issues" ON "pim_products" USING gin ("issue_codes")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_specifics" ON "pim_products" USING gin ("specifics" jsonb_path_ops)`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_part_numbers" ON "pim_products" USING gin ("part_numbers")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_brand" ON "pim_products" ("brand")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_category" ON "pim_products" ("category_id")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_source" ON "pim_products" ("source")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_make" ON "pim_products" ("make")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_part_type" ON "pim_products" ("part_type")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_status_score" ON "pim_products" ("ebay_status", "quality_score")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_price" ON "pim_products" ("price")`,
      `CREATE INDEX IF NOT EXISTS "idx_pim_products_primary_pn" ON "pim_products" ("primary_part_number")`,
    ]) {
      await queryRunner.query(sql);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_product_part_numbers" (
        "product_id" bigint NOT NULL REFERENCES "pim_products" ("id") ON DELETE CASCADE,
        "number" text NOT NULL,
        "kind" varchar(12) NOT NULL,
        "raw" text NOT NULL,
        PRIMARY KEY ("product_id", "number", "kind")
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_pim_part_numbers_number" ON "pim_product_part_numbers" ("number" text_pattern_ops)`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_product_specifics" (
        "product_id" bigint NOT NULL REFERENCES "pim_products" ("id") ON DELETE CASCADE,
        "name" text NOT NULL,
        "value" text NOT NULL,
        "raw_name" text,
        PRIMARY KEY ("product_id", "name", "value")
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_pim_specifics_name_value" ON "pim_product_specifics" ("name", "value")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_product_issues" (
        "product_id" bigint NOT NULL REFERENCES "pim_products" ("id") ON DELETE CASCADE,
        "code" varchar(40) NOT NULL,
        "detail" jsonb,
        PRIMARY KEY ("product_id", "code")
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_pim_issues_code" ON "pim_product_issues" ("code")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_enrichment_suggestions" (
        "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        "product_id" bigint NOT NULL REFERENCES "pim_products" ("id") ON DELETE CASCADE,
        "field" varchar(80) NOT NULL,
        "rule" varchar(40) NOT NULL,
        "current_value" text,
        "suggested_value" text NOT NULL,
        "confidence" real NOT NULL,
        "status" varchar(12) NOT NULL DEFAULT 'pending',
        "decided_by" uuid,
        "decided_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_pim_suggestions" UNIQUE ("product_id", "field", "rule")
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_pim_suggestions_status_rule" ON "pim_enrichment_suggestions" ("status", "rule")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_analysis_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "status" varchar(16) NOT NULL,
        "trigger" varchar(16) NOT NULL DEFAULT 'manual',
        "product_count" int NOT NULL DEFAULT 0,
        "issue_count" int NOT NULL DEFAULT 0,
        "suggestion_count" int NOT NULL DEFAULT 0,
        "summary" jsonb,
        "error" text,
        "started_by" uuid,
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "finished_at" timestamptz
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_pim_runs_started" ON "pim_analysis_runs" ("started_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_analysis_runs"`);
    await queryRunner.query(
      `DROP TABLE IF EXISTS "pim_enrichment_suggestions"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_product_issues"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_product_specifics"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_product_part_numbers"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_products"`);
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS pim_products_search_update()`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_import_batches"`);
  }
}
