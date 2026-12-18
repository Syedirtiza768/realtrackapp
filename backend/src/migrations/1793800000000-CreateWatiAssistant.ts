import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WhatsApp sales assistant over WATI (docs/architecture/WATI_ASSISTANT.md).
 *
 * - wati_accounts: any number of connected WATI workspaces, added from the
 *   /whatsapp page. Token and webhook secret are encrypted with
 *   TOKEN_ENCRYPTION_KEY; the webhook finds its account by the secret's hash.
 * - wati_conversations: one row per (account, WhatsApp contact); bot/human
 *   status, lead stage and the handoff record.
 * - wati_messages: inbound and outbound messages. Inbound rows with
 *   replied_at NULL are unanswered; the sweeper hands those chats to a human.
 *
 * New tables only; nothing existing is altered.
 */
export class CreateWatiAssistant1793800000000 implements MigrationInterface {
  name = 'CreateWatiAssistant1793800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS wati_accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name varchar(120) NOT NULL UNIQUE,
        api_endpoint varchar(300) NOT NULL,
        api_token_enc text NOT NULL,
        webhook_secret_enc text NOT NULL,
        webhook_secret_hash varchar(64) NOT NULL UNIQUE,
        mode varchar(8) NOT NULL DEFAULT 'off',
        is_active boolean NOT NULL DEFAULT true,
        test_numbers text[] NOT NULL DEFAULT '{}',
        handoff_emails text[] NOT NULL DEFAULT '{}',
        bot_operator_email varchar(200) NULL,
        business_name varchar(120) NOT NULL DEFAULT 'PartsBazar360',
        part_link_template varchar(300) NULL,
        max_silence_seconds integer NOT NULL DEFAULT 180,
        human_hold_hours integer NOT NULL DEFAULT 24,
        max_ai_turns_per_day integer NOT NULL DEFAULT 40,
        last_webhook_at timestamptz NULL,
        last_tested_at timestamptz NULL,
        last_test_ok boolean NULL,
        last_error text NULL,
        created_by uuid NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_wati_account_mode CHECK (mode IN ('off','test','all'))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS wati_conversations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id uuid NOT NULL REFERENCES wati_accounts(id) ON DELETE CASCADE,
        wa_id varchar(40) NOT NULL,
        sender_name varchar(200) NULL,
        status varchar(12) NOT NULL DEFAULT 'bot',
        lead_stage varchar(20) NOT NULL DEFAULT 'new',
        customer_details jsonb NOT NULL DEFAULT '{}',
        handoff_reason varchar(40) NULL,
        handoff_summary text NULL,
        handed_off_at timestamptz NULL,
        handoff_assignee varchar(200) NULL,
        handoff_error text NULL,
        last_inbound_at timestamptz NULL,
        last_reply_at timestamptz NULL,
        ai_turns integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_wati_conv_status CHECK (status IN ('bot','human')),
        CONSTRAINT chk_wati_conv_stage CHECK (lead_stage IN ('new','browsing','interested','ready_to_buy'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_wati_conv_status_inbound ON wati_conversations (status, last_inbound_at)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wati_conv_account_wa ON wati_conversations (account_id, wa_id)`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS wati_messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id uuid NOT NULL REFERENCES wati_conversations(id) ON DELETE CASCADE,
        direction varchar(8) NOT NULL,
        wati_message_id varchar(200) NULL,
        kind varchar(20) NOT NULL DEFAULT 'text',
        text text NOT NULL DEFAULT '',
        meta jsonb NULL,
        replied_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_wati_msg_direction CHECK (direction IN ('in','out','note'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_wati_msg_conv_created ON wati_messages (conversation_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wati_msg_inbound_id ON wati_messages (wati_message_id) WHERE direction = 'in' AND wati_message_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_wati_msg_unanswered ON wati_messages (created_at) WHERE direction = 'in' AND replied_at IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS wati_messages`);
    await queryRunner.query(`DROP TABLE IF EXISTS wati_conversations`);
    await queryRunner.query(`DROP TABLE IF EXISTS wati_accounts`);
  }
}
