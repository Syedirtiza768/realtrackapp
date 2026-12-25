import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rows of sheets uploaded in the pipeline. They decide which Image Drive folders
 * are enriched (docs/architecture/PHOTO_LISTINGS.md). Photos no longer queue a
 * folder by themselves, so what was still waiting goes on hold.
 */
export class CreatePhotoSheetRows1795800000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE photo_sheet_rows (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        pipeline_job_id uuid NOT NULL,
        filename text NOT NULL,
        row_no int NOT NULL,
        sku text,
        part_key text,
        data jsonb NOT NULL,
        folder_ids uuid[] NOT NULL DEFAULT '{}',
        status varchar(16) NOT NULL DEFAULT 'waiting',
        reasons jsonb NOT NULL DEFAULT '[]',
        before jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX idx_photo_sheet_rows_folders ON photo_sheet_rows USING gin (folder_ids)`);
    await q.query(`CREATE INDEX idx_photo_sheet_rows_sku ON photo_sheet_rows (sku)`);
    await q.query(`CREATE INDEX idx_photo_sheet_rows_part ON photo_sheet_rows (part_key)`);
    await q.query(`UPDATE photo_listing_jobs SET status = 'held', updated_at = now() WHERE status = 'queued'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE photo_sheet_rows`);
  }
}
