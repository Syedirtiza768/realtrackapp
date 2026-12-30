import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What photos, AI and eBay tell about each photo folder before anybody uploads
 * a sheet (it fills the downloaded pipeline sheet), which photos were asked for
 * and read, what the last download said and when (so an upload shows which cells
 * a person changed), and the finished listing of an uploaded row.
 */
export class PhotoFolderDrafts1796600100000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE photo_folder_stickers
        ADD COLUMN IF NOT EXISTS facts jsonb NOT NULL DEFAULT '[]',
        ADD COLUMN IF NOT EXISTS drafts jsonb NOT NULL DEFAULT '[]',
        ADD COLUMN IF NOT EXISTS drafted_at timestamptz,
        ADD COLUMN IF NOT EXISTS wanted_at timestamptz,
        ADD COLUMN IF NOT EXISTS wanted uuid[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS read_ids uuid[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS issued jsonb NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS exported jsonb NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS error text`);
    await q.query(`ALTER TABLE photo_sheet_rows ADD COLUMN IF NOT EXISTS finish jsonb`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_photo_sheet_rows_job ON photo_sheet_rows (pipeline_job_id)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_photo_sheet_rows_job`);
    await q.query(`ALTER TABLE photo_sheet_rows DROP COLUMN IF EXISTS finish`);
    await q.query(`
      ALTER TABLE photo_folder_stickers
        DROP COLUMN IF EXISTS facts, DROP COLUMN IF EXISTS drafts,
        DROP COLUMN IF EXISTS drafted_at, DROP COLUMN IF EXISTS wanted_at,
        DROP COLUMN IF EXISTS wanted, DROP COLUMN IF EXISTS read_ids,
        DROP COLUMN IF EXISTS issued, DROP COLUMN IF EXISTS exported, DROP COLUMN IF EXISTS error`);
  }
}
