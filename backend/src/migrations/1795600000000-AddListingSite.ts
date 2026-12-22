import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The eBay site each published listing is on (US, GB, DE, …), so US listings
 * can be shown apart from the other marketplaces. Adding an empty column does
 * not rewrite the table. The store read fills it in.
 *
 * The table has about 1.9 million rows. On production build the index first
 * with CREATE INDEX CONCURRENTLY; IF NOT EXISTS then skips it here, and the
 * table is never locked for writes.
 */
export class AddListingSite1795600000000 implements MigrationInterface {
  name = 'AddListingSite1795600000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE ebay_published_listings ADD COLUMN IF NOT EXISTS listing_site varchar(20)`,
    );
    await q.query(`
      CREATE INDEX IF NOT EXISTS idx_epl_org_site_status_updated
        ON ebay_published_listings (organization_id, listing_site, listing_status, updated_at DESC, id DESC)
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_epl_org_site_status_updated`);
    await q.query(
      `ALTER TABLE ebay_published_listings DROP COLUMN IF EXISTS listing_site`,
    );
  }
}
