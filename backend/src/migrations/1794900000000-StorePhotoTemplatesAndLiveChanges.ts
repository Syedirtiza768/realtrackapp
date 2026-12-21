import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store workspace, release 1 (docs/product/store-workspace.md): photo templates
 * per store and changes to live eBay listings made from Omni Core.
 *
 * - store_photo_templates: a store's designs and which photos they go on.
 * - store_photo_settings: the store's default design and its closing photos.
 * - store_photo_originals: the gallery before a design was applied, so it is
 *   never applied twice and can be undone.
 * - store_live_changes: every change sent to a live listing, with the old values.
 * - store_list_items.photo_template: 'none' or a template id; NULL = the default.
 */
export class StorePhotoTemplatesAndLiveChanges1794900000000 implements MigrationInterface {
  name = 'StorePhotoTemplatesAndLiveChanges1794900000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_photo_templates (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name varchar(80) NOT NULL,
        image_url text NOT NULL,
        width int NOT NULL CHECK (width > 0),
        height int NOT NULL CHECK (height > 0),
        area jsonb NOT NULL,
        layer varchar(8) NOT NULL DEFAULT 'over' CHECK (layer IN ('under','over')),
        fit varchar(8) NOT NULL DEFAULT 'contain' CHECK (fit IN ('contain','cover')),
        positions int[] NOT NULL DEFAULT '{}',
        version int NOT NULL DEFAULT 1,
        created_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_spt_store ON store_photo_templates (store_id)`,
    );
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_photo_settings (
        store_id uuid PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
        default_template_id uuid NULL REFERENCES store_photo_templates(id) ON DELETE SET NULL,
        closing_images jsonb NOT NULL DEFAULT '[]',
        updated_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_photo_originals (
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        listing_key text NOT NULL,
        urls jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (store_id, listing_key)
      )`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS store_live_changes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        batch_id uuid NOT NULL,
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        ebay_item_id varchar(64) NOT NULL,
        sku text NULL,
        title text NULL,
        action varchar(20) NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}',
        before jsonb NULL,
        status varchar(12) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
        result text NULL,
        requested_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz NULL
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_slc_store_created ON store_live_changes (store_id, created_at DESC)`,
    );
    // One open change per listing, so two people cannot edit it at once.
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_slc_open ON store_live_changes (store_id, ebay_item_id) WHERE status IN ('queued','running')`,
    );
    await q.query(
      `ALTER TABLE store_list_items ADD COLUMN IF NOT EXISTS photo_template varchar(36) NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE store_list_items DROP COLUMN IF EXISTS photo_template`,
    );
    for (const t of [
      'store_live_changes',
      'store_photo_originals',
      'store_photo_settings',
      'store_photo_templates',
    ])
      await q.query(`DROP TABLE IF EXISTS ${t}`);
  }
}
