import { MigrationInterface, QueryRunner } from 'typeorm';

/** What Omni Core has sent to Salvage OS, one row per SKU. */
export class CreateSalvageosSync1795500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS salvageos_sync (
        sku text PRIMARY KEY,
        status text NOT NULL,
        payload_hash text,
        error text,
        source_updated_at timestamptz NOT NULL,
        sent_at timestamptz,
        checked_at timestamptz NOT NULL DEFAULT now()
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS salvageos_sync`);
  }
}
