import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The day folder a photo is in on Google Drive. Empty until the sync's next full
 * list (once a day, or Sync now) fills it for the photos copied before.
 */
export class ImageDriveGoogleDay1796800000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE image_drive_assets ADD COLUMN IF NOT EXISTS google_day date`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE image_drive_assets DROP COLUMN IF EXISTS google_day`,
    );
  }
}
