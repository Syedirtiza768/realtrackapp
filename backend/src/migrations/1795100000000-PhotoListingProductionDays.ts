import { MigrationInterface, QueryRunner } from 'typeorm';
import { SET_PRODUCTION_DAYS } from '../photo-listings/production-days.js';

/**
 * PIM's "Google Drive date" filter: the day folders of the studio's Google
 * Drive an item was photographed in. New nullable column and two indexes; the
 * few thousand items made so far are filled in.
 */
export class PhotoListingProductionDays1795100000000 implements MigrationInterface {
  name = 'PhotoListingProductionDays1795100000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(
      `ALTER TABLE "photo_listing_items" ADD COLUMN IF NOT EXISTS "production_days" date[]`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_google_drive_sync_files_asset" ON "google_drive_sync_files" ("asset_id")`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_photo_listing_items_sku" ON "photo_listing_items" ("sku")`,
    );
    await q.query(SET_PRODUCTION_DAYS);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_photo_listing_items_sku"`);
    await q.query(`DROP INDEX IF EXISTS "idx_google_drive_sync_files_asset"`);
    await q.query(
      `ALTER TABLE "photo_listing_items" DROP COLUMN IF EXISTS "production_days"`,
    );
  }
}
