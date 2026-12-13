import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAutomotivePim1793400000000 implements MigrationInterface {
  name = 'AddAutomotivePim1793400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      SET LOCAL lock_timeout = '5s';
      ALTER TABLE catalog_products
        ADD COLUMN pim_stock_source text CHECK (pim_stock_source IN ('blackline','owned_new','donor_600','new_vendor','used_vendor')),
        ADD COLUMN pim_production_type text CHECK (pim_production_type IN ('studio','catalog')),
        ADD COLUMN pim_produced_on date,
        ADD COLUMN pim_stocked_on date,
        ADD COLUMN pim_part_class text CHECK (pim_part_class IN ('engine','bumper','other')),
        ADD COLUMN pim_engine_condition text CHECK (pim_engine_condition IN ('ENG OK','ENG WD','ENG PO')),
        ADD COLUMN pim_review_state text NOT NULL DEFAULT 'pending' CHECK (pim_review_state IN ('pending','submitted','approved')),
        ADD COLUMN pim_review_evidence jsonb NOT NULL DEFAULT '{}',
        ADD COLUMN pim_bin_reference text,
        ADD CONSTRAINT ck_catalog_pim_engine_class CHECK (pim_engine_condition IS NULL OR pim_part_class IS NOT DISTINCT FROM 'engine')
    `);
    await queryRunner.query(`
      CREATE INDEX idx_catalog_pim_source ON catalog_products (organization_id, pim_stock_source, pim_production_type)
        WHERE pim_stock_source IS NOT NULL;
      CREATE INDEX idx_catalog_pim_production ON catalog_products (organization_id, pim_produced_on, pim_production_type)
        WHERE pim_produced_on IS NOT NULL;
      CREATE INDEX idx_catalog_pim_oem ON catalog_products (lower(regexp_replace(oem_part_number, '[[:space:]-]', '', 'g')))
        WHERE pim_stock_source IS NOT NULL;
      CREATE INDEX idx_catalog_pim_mpn ON catalog_products (lower(regexp_replace(mpn, '[[:space:]-]', '', 'g')))
        WHERE pim_stock_source IS NOT NULL;
      CREATE TABLE pim_inquiries (
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        event_id varchar(160) NOT NULL,
        part_number varchar(120) NOT NULL,
        vehicle jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (organization_id, event_id)
      );
      CREATE INDEX idx_pim_inquiries_recent ON pim_inquiries (organization_id, created_at DESC, event_id);
      CREATE TABLE pim_draft_batches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        input_hash text NOT NULL,
        incoming_count int NOT NULL,
        staged_count int NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (organization_id, store_id, input_hash)
      );
      CREATE TABLE pim_draft_rows (
        batch_id uuid NOT NULL REFERENCES pim_draft_batches(id) ON DELETE CASCADE,
        product_id uuid NOT NULL REFERENCES catalog_products(id) ON DELETE CASCADE,
        sku text NOT NULL,
        disposition text NOT NULL DEFAULT 'pending' CHECK (disposition IN ('pending','reviewed','excluded')),
        note text,
        review_version text,
        reviewed_by uuid,
        reviewed_at timestamptz,
        PRIMARY KEY (batch_id, product_id)
      );
      CREATE FUNCTION reset_pim_review_on_product_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.pim_review_state <> 'pending' AND
          ROW(NEW.sku, NEW.mpn, NEW.oem_part_number, NEW.title, NEW.description, NEW.part_type,
            NEW.condition_id, NEW.condition_label, NEW.image_urls, NEW.fitment_data)
          IS DISTINCT FROM
          ROW(OLD.sku, OLD.mpn, OLD.oem_part_number, OLD.title, OLD.description, OLD.part_type,
            OLD.condition_id, OLD.condition_label, OLD.image_urls, OLD.fitment_data)
        THEN
          NEW.pim_review_state := 'pending';
          NEW.pim_review_evidence := '{}';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_reset_pim_review BEFORE UPDATE OF sku, mpn, oem_part_number, title, description,
        part_type, condition_id, condition_label, image_urls, fitment_data ON catalog_products
        FOR EACH ROW EXECUTE FUNCTION reset_pim_review_on_product_change();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE pim_draft_rows, pim_draft_batches, pim_inquiries;
      DROP TRIGGER trg_reset_pim_review ON catalog_products;
      DROP FUNCTION reset_pim_review_on_product_change();
      DROP INDEX idx_catalog_pim_source, idx_catalog_pim_production, idx_catalog_pim_oem, idx_catalog_pim_mpn;
      ALTER TABLE catalog_products DROP COLUMN pim_stock_source, DROP COLUMN pim_production_type,
        DROP COLUMN pim_produced_on, DROP COLUMN pim_stocked_on, DROP COLUMN pim_part_class,
        DROP COLUMN pim_engine_condition, DROP COLUMN pim_review_state, DROP COLUMN pim_review_evidence,
        DROP COLUMN pim_bin_reference;
    `);
  }
}
