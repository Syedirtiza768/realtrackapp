import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * FEBEST KTYPE fitment (2026-12-14).
 *
 * The FEBEST master file lists, per article, the vehicle identifiers (KTYPE,
 * TecDoc) it fits. `pim_supplier_ktypes` holds those pairs, keyed by the
 * upper-case article number (which is the PIM SKU). The PIM source sync
 * (`backend/src/pim/pim-sources.ts`) maps each KTYPE to vehicles through
 * `ebay_mvl_entries.ktype` and writes `febest_ktype` fitment for FEBEST
 * products that have no other fitment source.
 *
 * The rows themselves are loaded from the supplier files, not by this
 * migration. New object only.
 */
export class AddPimSupplierKtypes1793300000000 implements MigrationInterface {
  name = 'AddPimSupplierKtypes1793300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pim_supplier_ktypes" (
        "sku" text NOT NULL,
        "ktype" text NOT NULL,
        PRIMARY KEY ("sku", "ktype")
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "pim_supplier_ktypes"`);
  }
}
