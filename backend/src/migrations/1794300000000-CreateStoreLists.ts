import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store lists (docs/product/store-lists.md): the parts a team picked from PIM
 * for one eBay store. New tables only.
 *
 * - team_stores: the stores a team runs. Members of an active team get
 *   `operate` access to them (StoreAccessService).
 * - store_list_items: one row per store and catalog product. Nothing is
 *   reserved; the same product may be in many lists. The live_* columns are a
 *   copy of what eBay shows, refreshed by StoreListsService.
 * - store_list_events: who added or removed what.
 */
export class CreateStoreLists1794300000000 implements MigrationInterface {
  name = 'CreateStoreLists1794300000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS team_stores (
        team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        created_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (team_id, store_id)
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_team_stores_store ON team_stores (store_id)`,
    );
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_list_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        catalog_product_id uuid NOT NULL REFERENCES catalog_products(id) ON DELETE CASCADE,
        source varchar(16) NOT NULL DEFAULT 'picked' CHECK (source IN ('picked','existing')),
        added_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        live_status varchar(16) NOT NULL DEFAULT 'none' CHECK (live_status IN ('none','live','ended')),
        ebay_item_id varchar(100) NULL,
        live_price numeric(12,2) NULL,
        live_currency varchar(10) NULL,
        live_quantity int NULL,
        live_checked_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_store_list_item UNIQUE (store_id, catalog_product_id)
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_sli_product ON store_list_items (catalog_product_id)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_sli_store_created ON store_list_items (store_id, created_at DESC, id)`,
    );
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_list_events (
        id bigserial PRIMARY KEY,
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        catalog_product_id uuid NULL REFERENCES catalog_products(id) ON DELETE SET NULL,
        actor_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        action varchar(24) NOT NULL,
        detail jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_sle_store_created ON store_list_events (store_id, created_at DESC)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_sle_product ON store_list_events (catalog_product_id)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS store_list_events`);
    await q.query(`DROP TABLE IF EXISTS store_list_items`);
    await q.query(`DROP TABLE IF EXISTS team_stores`);
  }
}
