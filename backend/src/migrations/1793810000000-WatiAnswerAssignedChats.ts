import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WhatsApp assistant: per-account option to keep answering chats that WATI
 * auto-assigns to an agent until an agent actually replies
 * (docs/architecture/WATI_ASSISTANT.md). Default off keeps the old behaviour.
 */
export class WatiAnswerAssignedChats1793810000000 implements MigrationInterface {
  name = 'WatiAnswerAssignedChats1793810000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE wati_accounts ADD COLUMN IF NOT EXISTS answer_assigned_chats boolean NOT NULL DEFAULT false`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE wati_accounts DROP COLUMN IF EXISTS answer_assigned_chats`);
  }
}
