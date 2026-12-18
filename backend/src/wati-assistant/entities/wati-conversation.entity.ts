import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** bot: the assistant answers. human: handed off, the assistant stays silent. */
export type WatiConversationStatus = 'bot' | 'human';

/** How close the customer is to buying, as judged by the assistant. */
export type WatiLeadStage = 'new' | 'browsing' | 'interested' | 'ready_to_buy';

export const WATI_LEAD_STAGES: WatiLeadStage[] = ['new', 'browsing', 'interested', 'ready_to_buy'];

/**
 * One WhatsApp contact talking to one connected WATI account (keyed by the
 * account and WATI's `waId`, the number with country code and no `+`).
 */
@Entity('wati_conversations')
@Index('idx_wati_conv_status_inbound', ['status', 'lastInboundAt'])
@Index('uq_wati_conv_account_wa', ['accountId', 'waId'], { unique: true })
export class WatiConversation {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'account_id', type: 'uuid' }) accountId!: string;

  @Column({ name: 'wa_id', type: 'varchar', length: 40 }) waId!: string;

  @Column({ name: 'sender_name', type: 'varchar', length: 200, nullable: true }) senderName!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'bot' }) status!: WatiConversationStatus;

  @Column({ name: 'lead_stage', type: 'varchar', length: 20, default: 'new' }) leadStage!: WatiLeadStage;

  /** Name, vehicle, VIN, location, wanted part: whatever the customer gave. */
  @Column({ name: 'customer_details', type: 'jsonb', default: () => "'{}'" })
  customerDetails!: Record<string, string>;

  @Column({ name: 'handoff_reason', type: 'varchar', length: 40, nullable: true }) handoffReason!: string | null;

  /** What the human agent needs to know, written by the assistant. */
  @Column({ name: 'handoff_summary', type: 'text', nullable: true }) handoffSummary!: string | null;

  @Column({ name: 'handed_off_at', type: 'timestamptz', nullable: true }) handedOffAt!: Date | null;

  /** Who the chat was assigned to in WATI, or null when assignment failed. */
  @Column({ name: 'handoff_assignee', type: 'varchar', length: 200, nullable: true }) handoffAssignee!: string | null;

  /** Why the WATI assignment failed, so staff can pick the chat up by hand. */
  @Column({ name: 'handoff_error', type: 'text', nullable: true }) handoffError!: string | null;

  @Column({ name: 'last_inbound_at', type: 'timestamptz', nullable: true }) lastInboundAt!: Date | null;

  @Column({ name: 'last_reply_at', type: 'timestamptz', nullable: true }) lastReplyAt!: Date | null;

  @Column({ name: 'ai_turns', type: 'integer', default: 0 }) aiTurns!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}
