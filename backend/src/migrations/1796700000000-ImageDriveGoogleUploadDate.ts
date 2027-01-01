import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When a photo was uploaded to Google Drive. Empty until the sync's next full
 * list (once a day, or Sync now) fills it for the photos copied before.
 */
export class ImageDriveGoogleUploadDate1796700000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE image_drive_assets ADD COLUMN IF NOT EXISTS google_uploaded_at timestamptz`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE image_drive_assets DROP COLUMN IF EXISTS google_uploaded_at`,
    );
  }
}
