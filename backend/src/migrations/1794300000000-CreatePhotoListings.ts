import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Photo listings (docs/architecture/PHOTO_LISTINGS.md): Image Drive part folders
 * become catalogue listings.
 *
 * - image_drive_folders.notes: text of a .txt file uploaded with the photos.
 * - photo_listing_jobs: one row per folder, the work queue.
 * - photo_listing_items: one row per SKU found in a folder, with the outcome.
 *
 * New nullable column, tables and sequence only.
 */
export class CreatePhotoListings1794300000000 implements MigrationInterface {
  name = 'CreatePhotoListings1794300000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(
      `ALTER TABLE "image_drive_folders" ADD COLUMN IF NOT EXISTS "notes" text`,
    );
    await q.query(`
      CREATE TABLE IF NOT EXISTS "photo_listing_jobs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "folder_id" uuid NOT NULL UNIQUE REFERENCES "image_drive_folders"("id") ON DELETE CASCADE,
        "status" varchar(12) NOT NULL DEFAULT 'queued',
        "priority" smallint NOT NULL DEFAULT 0,
        "ready_at" timestamptz NOT NULL DEFAULT now(),
        "attempts" integer NOT NULL DEFAULT 0,
        "claim_token" uuid,
        "claimed_at" timestamptz,
        "error" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_photo_listing_jobs_queue"
        ON "photo_listing_jobs" ("status", "priority" DESC, "ready_at" DESC)`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS "photo_listing_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "job_id" uuid NOT NULL REFERENCES "photo_listing_jobs"("id") ON DELETE CASCADE,
        "sku" text,
        "part_number" text,
        "title" text,
        "outcome" varchar(12) NOT NULL,
        "reasons" jsonb NOT NULL DEFAULT '[]',
        "data" jsonb NOT NULL DEFAULT '{}',
        "catalog_product_id" uuid REFERENCES "catalog_products"("id") ON DELETE SET NULL,
        "listing_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_photo_listing_items_job" ON "photo_listing_items" ("job_id")`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_photo_listing_items_outcome" ON "photo_listing_items" ("outcome", "updated_at" DESC)`,
    );
    // listing_records is unique on (file, sheet, row).
    await q.query(`CREATE SEQUENCE IF NOT EXISTS "photo_listing_row_seq"`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP SEQUENCE IF EXISTS "photo_listing_row_seq"`);
    await q.query(`DROP TABLE IF EXISTS "photo_listing_items"`);
    await q.query(`DROP TABLE IF EXISTS "photo_listing_jobs"`);
    await q.query(
      `ALTER TABLE "image_drive_folders" DROP COLUMN IF EXISTS "notes"`,
    );
  }
}
