import { MigrationInterface, QueryRunner } from 'typeorm';

const key = (column: string) => `upper(btrim(${column}, E' \\t\\r\\n'))`;

/**
 * One SKU is one item, whatever its letter case.
 *
 * catalog_products and active listing_records get unique indexes. A listing
 * with no marketplace counts as its own marketplace (the older index skipped
 * NULL, which is how 21,834 extra drafts built up).
 *
 * pim_products still holds 98 pairs that differ only in case and are mostly
 * different parts, so it cannot take a unique index yet: a trigger stops new
 * ones and leaves the existing pairs alone.
 */
export class UniqueSkuGuards1796300000000 implements MigrationInterface {
  name = 'UniqueSkuGuards1796300000000';

  public async up(q: QueryRunner): Promise<void> {
    // Retire unpublished extras created since the 2026-12-30 cleanup.
    await q.query(`
      CREATE TABLE IF NOT EXISTS sku_dedupe_retired_listings_20261230 (
        id uuid, kept_id uuid, sku text, old_updated_at timestamptz, retired_at timestamptz)`);
    await q.query(`
      WITH x AS (
        SELECT l.id, l."customLabelSku" AS sku, l.status::text AS status, l."ebayListingId" AS ebay,
               l."shopifyProductId" AS shop, l."publishedAt" AS pub, l."updatedAt" AS old_updated_at,
               first_value(l.id) OVER w AS kept_id, row_number() OVER w AS rn
        FROM listing_records l
        WHERE l."deletedAt" IS NULL AND l.marketplace IS NULL AND ${key('l."customLabelSku"')} <> ''
        WINDOW w AS (PARTITION BY ${key('l."customLabelSku"')}
          ORDER BY (l."ebayListingId" IS NOT NULL) DESC, (l.status::text = 'published') DESC,
                   (coalesce(l."itemPhotoUrl", '') <> '') DESC, (l."startPriceNum" IS NOT NULL) DESC,
                   l."updatedAt" DESC, l.id)
      ), retired AS (
        INSERT INTO sku_dedupe_retired_listings_20261230 (id, kept_id, sku, old_updated_at, retired_at)
        SELECT id, kept_id, sku, old_updated_at, now() FROM x
        WHERE rn > 1 AND status = 'draft' AND ebay IS NULL AND shop IS NULL AND pub IS NULL
        RETURNING id
      )
      UPDATE listing_records l SET "deletedAt" = now() FROM retired r WHERE l.id = r.id`);

    // A leftover duplicate must not stop the backend from booting: warn and skip.
    await this.uniqueIndex(q, 'uq_catalog_sku_ci', 'catalog_products', key('sku'), `${key('sku')} <> ''`);
    await this.uniqueIndex(
      q,
      'uq_listing_sku_ci_active',
      'listing_records',
      `${key('"customLabelSku"')}, (coalesce(marketplace, ''))`,
      `"deletedAt" IS NULL AND ${key('"customLabelSku"')} <> ''`,
    );

    await q.query(`CREATE INDEX IF NOT EXISTS idx_pim_products_sku_key ON pim_products (${key('sku')})`);
    await q.query(`
      CREATE OR REPLACE FUNCTION pim_block_sku_variant() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        -- The exact SKU is left to uq_pim_products_sku and ON CONFLICT (sku).
        IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM pim_products WHERE sku = NEW.sku) THEN
          RETURN NEW;
        END IF;
        IF EXISTS (SELECT 1 FROM pim_products WHERE ${key('sku')} = ${key('NEW.sku')} AND id <> NEW.id) THEN
          IF TG_OP = 'UPDATE' THEN
            RAISE unique_violation USING MESSAGE = 'SKU already exists: ' || NEW.sku;
          END IF;
          -- Skipped, not raised: one variant must not fail the whole daily sync.
          RAISE WARNING 'PIM product not added, SKU already exists in another letter case: %', NEW.sku;
          RETURN NULL;
        END IF;
        RETURN NEW;
      END
      $fn$`);
    await q.query('DROP TRIGGER IF EXISTS trg_pim_block_sku_variant ON pim_products');
    await q.query(`
      CREATE TRIGGER trg_pim_block_sku_variant BEFORE INSERT ON pim_products
      FOR EACH ROW EXECUTE FUNCTION pim_block_sku_variant()`);
    await q.query('DROP TRIGGER IF EXISTS trg_pim_block_sku_rename ON pim_products');
    await q.query(`
      CREATE TRIGGER trg_pim_block_sku_rename BEFORE UPDATE OF sku ON pim_products
      FOR EACH ROW WHEN (OLD.sku IS DISTINCT FROM NEW.sku)
      EXECUTE FUNCTION pim_block_sku_variant()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TRIGGER IF EXISTS trg_pim_block_sku_variant ON pim_products');
    await q.query('DROP TRIGGER IF EXISTS trg_pim_block_sku_rename ON pim_products');
    await q.query('DROP FUNCTION IF EXISTS pim_block_sku_variant()');
    await q.query('DROP INDEX IF EXISTS idx_pim_products_sku_key');
    await q.query('DROP INDEX IF EXISTS uq_listing_sku_ci_active');
    await q.query('DROP INDEX IF EXISTS uq_catalog_sku_ci');
  }

  private async uniqueIndex(
    q: QueryRunner,
    name: string,
    table: string,
    columns: string,
    where: string,
  ): Promise<void> {
    const duplicates = (await q.query(
      `SELECT 1 FROM ${table} WHERE ${where} GROUP BY ${columns} HAVING count(*) > 1 LIMIT 1`,
    )) as unknown[];
    if (duplicates.length > 0) {
      console.warn(`${name} NOT created: ${table} still has duplicate SKUs`);
      return;
    }
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${table} (${columns}) WHERE ${where}`);
  }
}
