import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Only folders from Google Drive are enriched for now (owner, 2026-12-21). The
 * others were parked with ready_at = infinity; give them their own status.
 */
export class PhotoListingJobsOnHold1794600000000 implements MigrationInterface {
  name = 'PhotoListingJobsOnHold1794600000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE "photo_listing_jobs" SET "status" = 'held', "ready_at" = "created_at"
        WHERE "status" = 'queued' AND "ready_at" = 'infinity'`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE "photo_listing_jobs" SET "status" = 'queued', "ready_at" = 'infinity'
        WHERE "status" = 'held'`,
    );
  }
}
