import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * EbayMvlStoreService compares makes and models without regard to case. No
 * index covered that, so every check of a vehicle read the whole list
 * (380,000 rows for the US). Prod got it beforehand with CONCURRENTLY
 * (2026-12-21); there this changes nothing.
 */
export class MvlEntriesNameIndex1794700000000 implements MigrationInterface {
  name = 'MvlEntriesNameIndex1794700000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_ebay_mvl_entries_names"
         ON "ebay_mvl_entries" ("release_id", lower("make"), lower("model"), "year")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_ebay_mvl_entries_names"`);
  }
}
