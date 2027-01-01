import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The log of Google Drive folder renames applied to Image Drive (enough to undo
 * one), and an index for finding whether a stored file's key is already taken.
 */
export class ImageDriveSyncRenames1796900000000 implements MigrationInterface {
  name = 'ImageDriveSyncRenames1796900000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS image_drive_sync_renames (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        old_name text NOT NULL,
        new_name text NOT NULL,
        renamed_folder boolean NOT NULL,
        from_folder_id uuid NOT NULL,
        to_folder_id uuid NOT NULL,
        asset_ids uuid[] NOT NULL,
        stale_skus text[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_image_drive_sync_renames_created
         ON image_drive_sync_renames (created_at DESC)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_image_drive_assets_s3key
         ON image_drive_assets (s3_key)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_image_drive_assets_s3key`);
    await q.query(`DROP TABLE IF EXISTS image_drive_sync_renames`);
  }
}
