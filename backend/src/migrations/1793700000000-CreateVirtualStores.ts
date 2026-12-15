import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Personal virtual stores (docs/product/virtual-stores.md).
 *
 * A person "claims" units of a catalog/PIM product into their own virtual
 * store, then publishes those units to eBay stores assigned to them.
 *
 * - virtual_store_claims: units held by one person. At most one active claim
 *   per (person, product); held units never exceed catalog_products.quantity
 *   (enforced in VirtualStoresService under a product row lock).
 * - virtual_store_listings: how a claim's units are split across eBay stores.
 *   One pending/live owner per (product, eBay account, marketplace), because
 *   eBay allows one SKU per seller account.
 * - virtual_store_sales: one row per order line applied to a claim, so a
 *   repeated order.new event never takes the same sale twice.
 * - virtual_store_events: audit trail of every claim and publish action.
 *
 * New tables only; nothing existing is altered.
 */
export class CreateVirtualStores1793700000000 implements MigrationInterface {
  name = 'CreateVirtualStores1793700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS virtual_store_claims (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        catalog_product_id uuid NOT NULL REFERENCES catalog_products(id) ON DELETE CASCADE,
        qty_claimed int NOT NULL CHECK (qty_claimed >= 0),
        qty_sold int NOT NULL DEFAULT 0 CHECK (qty_sold >= 0),
        status varchar(16) NOT NULL DEFAULT 'active',
        expires_at timestamptz NULL,
        reminded_at timestamptz NULL,
        release_reason varchar(40) NULL,
        released_by uuid NULL,
        released_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_vsc_status CHECK (status IN ('active','released','expired','sold_out'))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_vsc_active_user_product ON virtual_store_claims (user_id, catalog_product_id) WHERE status = 'active'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vsc_active_product ON virtual_store_claims (catalog_product_id) WHERE status = 'active'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vsc_org_user_status ON virtual_store_claims (organization_id, user_id, status)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vsc_expiry ON virtual_store_claims (expires_at) WHERE status = 'active' AND expires_at IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS virtual_store_listings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        claim_id uuid NOT NULL REFERENCES virtual_store_claims(id) ON DELETE CASCADE,
        organization_id uuid NOT NULL,
        catalog_product_id uuid NOT NULL REFERENCES catalog_products(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        ebay_account_id uuid NOT NULL,
        marketplace_id varchar(30) NOT NULL,
        qty_listed int NOT NULL DEFAULT 0 CHECK (qty_listed >= 0),
        status varchar(16) NOT NULL DEFAULT 'pending',
        job_id uuid NULL,
        last_error text NULL,
        access_flagged_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_vsl_status CHECK (status IN ('pending','live','ended','failed','sold_out'))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_vsl_open_product_account ON virtual_store_listings (catalog_product_id, ebay_account_id, marketplace_id) WHERE status IN ('pending','live')`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_vsl_open_claim_store ON virtual_store_listings (claim_id, store_id) WHERE status IN ('pending','live')`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vsl_claim ON virtual_store_listings (claim_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vsl_open_store ON virtual_store_listings (store_id) WHERE status IN ('pending','live')`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS virtual_store_sales (
        order_item_id uuid PRIMARY KEY REFERENCES order_items(id) ON DELETE CASCADE,
        claim_id uuid NOT NULL REFERENCES virtual_store_claims(id) ON DELETE CASCADE,
        listing_id uuid NOT NULL REFERENCES virtual_store_listings(id) ON DELETE CASCADE,
        qty int NOT NULL CHECK (qty > 0),
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vss_claim ON virtual_store_sales (claim_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS virtual_store_events (
        id bigserial PRIMARY KEY,
        organization_id uuid NOT NULL,
        claim_id uuid NULL REFERENCES virtual_store_claims(id) ON DELETE SET NULL,
        actor_user_id uuid NULL,
        action varchar(32) NOT NULL,
        detail jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vse_claim ON virtual_store_events (claim_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_vse_org_created ON virtual_store_events (organization_id, created_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS virtual_store_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS virtual_store_sales`);
    await queryRunner.query(`DROP TABLE IF EXISTS virtual_store_listings`);
    await queryRunner.query(`DROP TABLE IF EXISTS virtual_store_claims`);
  }
}
