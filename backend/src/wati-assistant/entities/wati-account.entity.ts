import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** off: record only. test: answer only testNumbers. all: answer everyone. */
export type WatiAssistantMode = 'off' | 'test' | 'all';
export const WATI_MODES: WatiAssistantMode[] = ['off', 'test', 'all'];

/**
 * One connected WATI workspace. Any number can be connected; each has its own
 * webhook URL (/api/wati/webhook/<secret>), token, rollout mode and agents.
 * The API token and webhook secret are AES-256-GCM encrypted with
 * TOKEN_ENCRYPTION_KEY; the secret's SHA-256 is what the webhook looks up.
 */
@Entity('wati_accounts')
export class WatiAccount {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ type: 'varchar', length: 120, unique: true }) name!: string;

  /** WATI > API Docs "API Endpoint", e.g. https://live-mt-server.wati.io/123456 */
  @Column({ name: 'api_endpoint', type: 'varchar', length: 300 }) apiEndpoint!: string;

  @Column({ name: 'api_token_enc', type: 'text', select: false }) apiTokenEnc!: string;

  @Column({ name: 'webhook_secret_enc', type: 'text', select: false }) webhookSecretEnc!: string;

  @Column({ name: 'webhook_secret_hash', type: 'varchar', length: 64, unique: true, select: false })
  webhookSecretHash!: string;

  @Column({ type: 'varchar', length: 8, default: 'off' }) mode!: WatiAssistantMode;

  @Column({ name: 'is_active', type: 'boolean', default: true }) isActive!: boolean;

  /** Digits only, with country code. */
  @Column({ name: 'test_numbers', type: 'text', array: true, default: () => "'{}'" }) testNumbers!: string[];

  /** WATI operator emails that ready buyers are assigned to. */
  @Column({ name: 'handoff_emails', type: 'text', array: true, default: () => "'{}'" }) handoffEmails!: string[];

  /** The bot's own WATI operator email (Connect AI Agents), if any. */
  @Column({ name: 'bot_operator_email', type: 'varchar', length: 200, nullable: true }) botOperatorEmail!: string | null;

  @Column({ name: 'business_name', type: 'varchar', length: 120, default: 'PartsBazar360' }) businessName!: string;

  /** Optional customer link per part; `{id}` is replaced. */
  @Column({ name: 'part_link_template', type: 'varchar', length: 300, nullable: true }) partLinkTemplate!: string | null;

  @Column({ name: 'max_silence_seconds', type: 'integer', default: 180 }) maxSilenceSeconds!: number;

  @Column({ name: 'human_hold_hours', type: 'integer', default: 24 }) humanHoldHours!: number;

  @Column({ name: 'max_ai_turns_per_day', type: 'integer', default: 40 }) maxAiTurnsPerDay!: number;

  /**
   * Keep answering chats that WATI auto-assigns to an agent. The assistant then
   * stops only when an agent actually replies (WATI "Session Message Sent"
   * webhook) or after its own handoff. Off: any assignment means "a person has it".
   */
  @Column({ name: 'answer_assigned_chats', type: 'boolean', default: false }) answerAssignedChats!: boolean;

  @Column({ name: 'last_webhook_at', type: 'timestamptz', nullable: true }) lastWebhookAt!: Date | null;

  @Column({ name: 'last_tested_at', type: 'timestamptz', nullable: true }) lastTestedAt!: Date | null;

  @Column({ name: 'last_test_ok', type: 'boolean', nullable: true }) lastTestOk!: boolean | null;

  @Column({ name: 'last_error', type: 'text', nullable: true }) lastError!: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true }) createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

/** Whether the assistant answers this contact on this account right now. */
export function answersFor(account: Pick<WatiAccount, 'mode' | 'isActive' | 'testNumbers'>, waId: string): boolean {
  if (!account.isActive) return false;
  if (account.mode === 'all') return true;
  if (account.mode === 'test')
    return (account.testNumbers ?? []).includes(waId.replace(/[^0-9]/g, ''));
  return false;
}
