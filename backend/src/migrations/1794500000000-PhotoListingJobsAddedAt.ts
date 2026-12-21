import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Photo folders are enriched newest first (owner, 2026-12-21). `added_at` is when
 * the folder's latest photo was added; for photos copied from Google Drive, when
 * they were put there, not when they were copied.
 */
export class PhotoListingJobsAddedAt1794500000000 implements MigrationInterface {
  name = 'PhotoListingJobsAddedAt1794500000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(
      `ALTER TABLE "photo_listing_jobs" ADD COLUMN IF NOT EXISTS "added_at" timestamptz NOT NULL DEFAULT now()`,
    );
    await q.query(
      `UPDATE "photo_listing_jobs" j SET "added_at" = coalesce(
         (SELECT max(a.created_at) FROM image_drive_assets a
           WHERE a.folder_id = j.folder_id AND a.deleted_at IS NULL), j.created_at)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_photo_listing_jobs_newest"
         ON "photo_listing_jobs" ("status", "added_at" DESC)`,
    );
    await q.query(`DROP INDEX IF EXISTS "idx_photo_listing_jobs_queue"`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_photo_listing_jobs_queue"
         ON "photo_listing_jobs" ("status", "priority" DESC, "ready_at" DESC)`,
    );
    await q.query(
      `ALTER TABLE "photo_listing_jobs" DROP COLUMN IF EXISTS "added_at"`,
    );
  }
}
