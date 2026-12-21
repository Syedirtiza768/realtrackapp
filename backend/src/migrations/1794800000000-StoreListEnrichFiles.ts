import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store lists, release 3 (docs/product/store-lists.md): export parts, enrich
 * them outside Omni Core, and import the result with a preview and an undo.
 *
 * - listing_store_overrides: a store's own item specifics and condition note,
 *   next to the title, description, category, price and vehicles it already has.
 * - store_list_imports / store_list_import_rows: one import and its parts, with
 *   what each part had before, so the import can be undone as a whole.
 */
export class StoreListEnrichFiles1794800000000 implements MigrationInterface {
  name = 'StoreListEnrichFiles1794800000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE listing_store_overrides
        ADD COLUMN IF NOT EXISTS aspect_overrides jsonb NULL,
        ADD COLUMN IF NOT EXISTS condition_note_override text NULL`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_list_imports (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        file_name varchar(255) NOT NULL,
        status varchar(12) NOT NULL DEFAULT 'preview' CHECK (status IN ('preview','applied','undone')),
        created_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        applied_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        applied_at timestamptz NULL,
        undone_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        undone_at timestamptz NULL
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_sl_imports_store ON store_list_imports (store_id, created_at DESC)`,
    );
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_list_import_rows (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        import_id uuid NOT NULL REFERENCES store_list_imports(id) ON DELETE CASCADE,
        row_no integer NOT NULL,
        sku text NOT NULL,
        catalog_product_id uuid NULL REFERENCES catalog_products(id) ON DELETE CASCADE,
        status varchar(12) NOT NULL CHECK (status IN ('ok','conflict','unchanged','refused')),
        low_price boolean NOT NULL DEFAULT false,
        messages jsonb NOT NULL DEFAULT '[]',
        changes jsonb NOT NULL DEFAULT '{}',
        new_values jsonb NOT NULL DEFAULT '{}',
        seen jsonb NOT NULL DEFAULT '{}',
        previous jsonb NULL,
        outcome varchar(12) NULL CHECK (outcome IN ('applied','skipped','undone','kept'))
      )`);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_sl_import_rows_part ON store_list_import_rows (import_id, catalog_product_id) WHERE status <> 'refused'`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_sl_import_rows_import ON store_list_import_rows (import_id, row_no)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS store_list_import_rows`);
    await q.query(`DROP TABLE IF EXISTS store_list_imports`);
    await q.query(`
      ALTER TABLE listing_store_overrides
        DROP COLUMN IF EXISTS aspect_overrides,
        DROP COLUMN IF EXISTS condition_note_override`);
  }
}
