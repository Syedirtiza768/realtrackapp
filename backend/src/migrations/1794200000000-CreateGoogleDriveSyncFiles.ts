import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which Google Drive photos the Image Drive sync has already dealt with
 * (docs/architecture/IMAGE_DRIVE_GOOGLE_SYNC.md). New table only. asset_id has no
 * foreign key on purpose: the row must outlive the Image Drive photo, or a photo
 * someone deleted would be imported again.
 */
export class CreateGoogleDriveSyncFiles1794200000000 implements MigrationInterface {
  name = 'CreateGoogleDriveSyncFiles1794200000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS "google_drive_sync_files" (
        "google_file_id" varchar(128) PRIMARY KEY,
        "drive_path" text NOT NULL,
        "part_number" text NOT NULL,
        "status" varchar(16) NOT NULL,
        "asset_id" uuid,
        "attempts" integer NOT NULL DEFAULT 0,
        "error" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_google_drive_sync_files_status"
        ON "google_drive_sync_files" ("status")`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "google_drive_sync_files"`);
  }
}
