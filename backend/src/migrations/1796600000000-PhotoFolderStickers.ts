import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * SKUs read from the stickers of Image Drive folders that are on hold. Reading a
 * sticker makes no listing, so it is kept apart from photo_listing_items.
 */
export class PhotoFolderStickers1796600000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS photo_folder_stickers (
        folder_id uuid PRIMARY KEY REFERENCES image_drive_folders(id) ON DELETE CASCADE,
        skus text[] NOT NULL DEFAULT '{}',
        read_through timestamptz,
        claimed_at timestamptz,
        attempts smallint NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS photo_folder_stickers`);
  }
}
