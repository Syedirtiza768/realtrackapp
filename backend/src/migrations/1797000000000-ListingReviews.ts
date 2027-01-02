import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A reviewer's mark on a part in the catalogue review list. Kept apart from
 * listing_records so marking a part does not change its version or history.
 */
export class ListingReviews1797000000000 implements MigrationInterface {
  name = 'ListingReviews1797000000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS listing_reviews (
        listing_id uuid PRIMARY KEY,
        status text NOT NULL CHECK (status IN ('reviewed', 'follow_up')),
        reviewed_by uuid,
        reviewed_at timestamptz NOT NULL DEFAULT now()
      )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS listing_reviews');
  }
}
