import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A selling price next to the source price of a PIM product.
 *
 * `price` / `currency` are what the product's source says. For a supplier feed
 * that is the supplier's list price in the supplier's currency (FEBEST: AED),
 * which must be kept. `selling_price` / `selling_currency` are what we ask for
 * it; empty means the source price is also the selling price, as before.
 */
export class AddPimSellingPrice1795700000000 implements MigrationInterface {
  name = 'AddPimSellingPrice1795700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      SET LOCAL lock_timeout = '5s';
      ALTER TABLE pim_products
        ADD COLUMN IF NOT EXISTS selling_price numeric(12,2),
        ADD COLUMN IF NOT EXISTS selling_currency varchar(3);
      ALTER TABLE pim_products DROP CONSTRAINT IF EXISTS chk_pim_products_selling_price;
      ALTER TABLE pim_products ADD CONSTRAINT chk_pim_products_selling_price
        CHECK ((selling_price IS NULL) = (selling_currency IS NULL) AND (selling_price IS NULL OR selling_price > 0));
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE pim_products
        DROP CONSTRAINT IF EXISTS chk_pim_products_selling_price,
        DROP COLUMN IF EXISTS selling_currency,
        DROP COLUMN IF EXISTS selling_price;
    `);
  }
}
