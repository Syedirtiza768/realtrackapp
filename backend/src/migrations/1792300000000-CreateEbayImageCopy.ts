import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tracking tables for the eBay listing photo copy (backend/scripts/ebay-image-copy).
 *
 * ebay_image_copies: one row per eBay source image URL. The key is the same
 * 20-hex digest the S3 keys use, so a listing's image_urls entry maps to its
 * copied WebP variants without a join table.
 *
 * ebay_image_copy_runs: one row per copy run, holding the listing cursor so a
 * stopped run resumes where it left off.
 *
 * Both statements are IF NOT EXISTS: production applies them out of band first,
 * so the boot-time run is a no-op there.
 */
export class CreateEbayImageCopy1792300000000 implements MigrationInterface {
  name = 'CreateEbayImageCopy1792300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ebay_image_copies (
        source_digest varchar(20) PRIMARY KEY,
        source_url text NOT NULL,
        source_host varchar(255) NOT NULL,
        status varchar(20) NOT NULL,
        s3_key text,
        width integer,
        height integer,
        canonical_bytes integer,
        thumb_bytes integer,
        sm_bytes integer,
        medium_bytes integer,
        lg_bytes integer,
        dominant_color varchar(7),
        http_status integer,
        attempts integer NOT NULL DEFAULT 1,
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ebay_image_copies_status
      ON ebay_image_copies (status)
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ebay_image_copy_runs (
        run_id varchar(64) PRIMARY KEY,
        status varchar(20) NOT NULL DEFAULT 'running',
        cursor_listing_id uuid,
        listings_done bigint NOT NULL DEFAULT 0,
        images_done bigint NOT NULL DEFAULT 0,
        images_failed bigint NOT NULL DEFAULT 0,
        started_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ebay_image_copy_runs`);
    await queryRunner.query(`DROP TABLE IF EXISTS ebay_image_copies`);
  }
}
