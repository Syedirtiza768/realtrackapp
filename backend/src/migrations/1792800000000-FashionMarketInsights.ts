import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fashion sales insights (2026-12-06): listings and order lines of the Fashion
 * eBay sellers, seeded from a 3Dsellers export and kept current by the live
 * eBay sync. Order lines hold no buyer names, addresses, phones or emails.
 */
export class FashionMarketInsights1792800000000 implements MigrationInterface {
  name = 'FashionMarketInsights1792800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fashion_market_listings" (
        "item_id" varchar(32) PRIMARY KEY,
        "seller_id" varchar(80) NOT NULL,
        "marketplace" varchar(8) NOT NULL,
        "status" varchar(16) NOT NULL,
        "sku" text,
        "title" text NOT NULL,
        "url" text,
        "price" numeric(12,2),
        "currency" varchar(3) NOT NULL DEFAULT 'USD',
        "quantity" int NOT NULL DEFAULT 0,
        "quantity_sold" int NOT NULL DEFAULT 0,
        "start_time" timestamptz,
        "end_time" timestamptz,
        "last_sale_at" timestamptz,
        "category_id" varchar(20),
        "category_path" text,
        "category_leaf" varchar(200),
        "department" varchar(60),
        "product_type" varchar(120),
        "brand" varchar(120),
        "size" varchar(120),
        "color" varchar(120),
        "condition" varchar(120),
        "item_location" varchar(4),
        "tags" text,
        "image_count" int NOT NULL DEFAULT 0,
        "specifics_count" int NOT NULL DEFAULT 0,
        "watch_count" int,
        "source" varchar(16) NOT NULL,
        "first_seen_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fml_seller_status" ON "fashion_market_listings" ("seller_id", "marketplace", "status")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fashion_market_order_lines" (
        "line_id" varchar(100) PRIMARY KEY,
        "order_id" varchar(40) NOT NULL,
        "seller_id" varchar(80) NOT NULL,
        "marketplace" varchar(8) NOT NULL,
        "store_id" uuid,
        "ordered_at" timestamptz NOT NULL,
        "paid_at" timestamptz,
        "shipped_at" timestamptz,
        "status" varchar(30) NOT NULL,
        "return_status" varchar(40),
        "currency" varchar(3) NOT NULL DEFAULT 'USD',
        "item_id" varchar(32),
        "sku" text,
        "title" text,
        "quantity" int NOT NULL DEFAULT 1,
        "line_total" numeric(12,2) NOT NULL DEFAULT 0,
        "order_total" numeric(12,2),
        "fee" numeric(12,2),
        "profit" numeric(12,2),
        "refund" numeric(12,2) NOT NULL DEFAULT 0,
        "ship_country" varchar(2),
        "ship_state" varchar(40),
        "buyer_key" varchar(16),
        "shipping_service" varchar(60),
        "source" varchar(16) NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fmol_seller_date" ON "fashion_market_order_lines" ("seller_id", "ordered_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fmol_order" ON "fashion_market_order_lines" ("order_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_fmol_item" ON "fashion_market_order_lines" ("item_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fashion_market_sellers" (
        "seller_id" varchar(80) PRIMARY KEY,
        "store_id" uuid,
        "ebay_account_id" uuid,
        "store_name" varchar(200),
        "baseline_at" timestamptz,
        "listings_synced_to" timestamptz,
        "orders_synced_to" timestamptz,
        "last_sync_at" timestamptz,
        "last_sync_status" varchar(20),
        "last_sync_error" text,
        "last_sync_changes" int NOT NULL DEFAULT 0,
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fashion_market_imports" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "file_name" varchar(300) NOT NULL,
        "kind" varchar(16),
        "seller_ids" text,
        "marketplaces" text,
        "row_count" int NOT NULL DEFAULT 0,
        "skipped_count" int NOT NULL DEFAULT 0,
        "ended_count" int NOT NULL DEFAULT 0,
        "exported_at" timestamptz,
        "status" varchar(16) NOT NULL,
        "error" text,
        "user_id" uuid,
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "finished_at" timestamptz
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "fashion_market_imports"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "fashion_market_sellers"`);
    await queryRunner.query(
      `DROP TABLE IF EXISTS "fashion_market_order_lines"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "fashion_market_listings"`);
  }
}
