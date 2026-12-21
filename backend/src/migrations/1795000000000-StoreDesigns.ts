import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store lists, release 4 (docs/product/store-designs.md): listing designs per
 * store. One table; a store without a design publishes as before.
 */
export class StoreDesigns1795000000000 implements MigrationInterface {
  name = 'StoreDesigns1795000000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_designs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name varchar(80) NOT NULL,
        look jsonb NOT NULL,
        blocks jsonb NOT NULL,
        is_default boolean NOT NULL DEFAULT false,
        category_ids text[] NOT NULL DEFAULT '{}',
        version int NOT NULL DEFAULT 1,
        updated_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_store_designs_store ON store_designs (store_id)`,
    );
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_store_designs_default ON store_designs (store_id) WHERE is_default`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS store_designs`);
  }
}
