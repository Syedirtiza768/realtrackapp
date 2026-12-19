import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Item locations: where each SKU physically sits (warehouse, and optionally a bin),
 * imported from SellerPundit / SalvageOS and editable in Omni Core.
 * See docs/architecture/WAREHOUSE_INVENTORY.md § Item locations.
 *
 * - warehouses / warehouse_locations get an external reference (source + id) so a
 *   re-import or a later API sync updates the same row instead of making a copy.
 * - item_locations: one row per SKU × warehouse assignment. Keyed by SKU text (the
 *   join key every source shares), not by inventory_items, so importing 146k
 *   SellerPundit SKUs does not create stock items or touch the stock ledger or any
 *   product quantity. `source_quantity` is a read-only snapshot from the source.
 * - item_location_events: append-only history of every create / move / import change.
 *
 * Adds nullable columns and new tables only.
 */
export class CreateItemLocations1793900000000 implements MigrationInterface {
  name = 'CreateItemLocations1793900000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`
      ALTER TABLE "warehouses"
        ADD COLUMN IF NOT EXISTS "external_source" varchar(30),
        ADD COLUMN IF NOT EXISTS "external_id" varchar(80)`);
    await q.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_warehouses_external"
        ON "warehouses" ("organization_id", "external_source", "external_id")
        WHERE "external_id" IS NOT NULL`);
    await q.query(`
      ALTER TABLE "warehouse_locations"
        ADD COLUMN IF NOT EXISTS "external_source" varchar(30),
        ADD COLUMN IF NOT EXISTS "external_id" varchar(80)`);
    await q.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_wl_external"
        ON "warehouse_locations" ("warehouse_id", "external_source", "external_id")
        WHERE "external_id" IS NOT NULL`);

    await q.query(`
      CREATE TABLE IF NOT EXISTS "item_locations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "sku" varchar(160) NOT NULL,
        "parent_sku" varchar(160),
        "title" text,
        "warehouse_id" uuid NOT NULL REFERENCES "warehouses"("id") ON DELETE RESTRICT,
        "location_id" uuid REFERENCES "warehouse_locations"("id") ON DELETE SET NULL,
        "batch_no" varchar(80),
        "source_quantity" integer,
        "source" varchar(30) NOT NULL DEFAULT 'omni',
        "external_id" varchar(80),
        "external_synced_at" timestamptz,
        "edited_in_omni_at" timestamptz,
        "needs_push" boolean NOT NULL DEFAULT false,
        "note" text,
        "updated_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_il_sku" CHECK (btrim("sku") <> '')
      )`);
    await q.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_il_external"
        ON "item_locations" ("organization_id", "source", "external_id")
        WHERE "external_id" IS NOT NULL`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_il_org_sku" ON "item_locations" ("organization_id", upper("sku"))`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_il_org_parent_sku" ON "item_locations" ("organization_id", upper("parent_sku")) WHERE "parent_sku" IS NOT NULL`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_il_warehouse" ON "item_locations" ("warehouse_id", "location_id")`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_il_needs_push" ON "item_locations" ("organization_id") WHERE "needs_push"`,
    );

    await q.query(`
      CREATE TABLE IF NOT EXISTS "item_location_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "item_location_id" uuid NOT NULL REFERENCES "item_locations"("id") ON DELETE CASCADE,
        "event_type" varchar(20) NOT NULL,
        "from_warehouse_id" uuid,
        "from_location_id" uuid,
        "to_warehouse_id" uuid,
        "to_location_id" uuid,
        "from_batch_no" varchar(80),
        "to_batch_no" varchar(80),
        "source" varchar(30) NOT NULL,
        "note" text,
        "actor_user_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_ile_type" CHECK ("event_type" IN ('created','moved','imported','updated'))
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_ile_item" ON "item_location_events" ("item_location_id", "created_at" DESC)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "item_location_events"`);
    await q.query(`DROP TABLE IF EXISTS "item_locations"`);
    await q.query(`DROP INDEX IF EXISTS "uq_wl_external"`);
    await q.query(
      `ALTER TABLE "warehouse_locations" DROP COLUMN IF EXISTS "external_id", DROP COLUMN IF EXISTS "external_source"`,
    );
    await q.query(`DROP INDEX IF EXISTS "uq_warehouses_external"`);
    await q.query(
      `ALTER TABLE "warehouses" DROP COLUMN IF EXISTS "external_id", DROP COLUMN IF EXISTS "external_source"`,
    );
  }
}
