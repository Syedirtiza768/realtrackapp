import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Orders record the marketplace's own state (2026-12-05). Every imported eBay
 * order used to stay `pending`: the importer never saw what happened on eBay.
 * The internal lifecycle `status` is untouched; these columns mirror eBay.
 */
export class OrderChannelStatus1792700000000 implements MigrationInterface {
  name = 'OrderChannelStatus1792700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "channel_status" varchar(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "channel_status_detail" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "channel_updated_at" timestamptz`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orders" DROP COLUMN IF EXISTS "channel_updated_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" DROP COLUMN IF EXISTS "channel_status_detail"`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" DROP COLUMN IF EXISTS "channel_status"`,
    );
  }
}
