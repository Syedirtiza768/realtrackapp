import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** in: from the customer. out: sent by the assistant. note: internal only. */
export type WatiMessageDirection = 'in' | 'out' | 'note';

/**
 * Every message of a WATI conversation the assistant saw or sent.
 * Inbound rows keep `repliedAt` null until the assistant answered them (or
 * a human took the chat), which is how the sweeper finds missed queries.
 */
@Entity('wati_messages')
@Index('idx_wati_msg_conv_created', ['conversationId', 'createdAt'])
export class WatiMessage {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'conversation_id', type: 'uuid' }) conversationId!: string;

  @Column({ type: 'varchar', length: 8 }) direction!: WatiMessageDirection;

  /** WATI `whatsappMessageId` (inbound) or the sent message id; dedupes webhook retries. */
  @Column({ name: 'wati_message_id', type: 'varchar', length: 200, nullable: true }) watiMessageId!: string | null;

  /** text, image, audio, document, location, button, list, … */
  @Column({ type: 'varchar', length: 20, default: 'text' }) kind!: string;

  @Column({ type: 'text', default: '' }) text!: string;

  /** Tool calls made for this reply, WATI send result, media info. */
  @Column({ type: 'jsonb', nullable: true }) meta!: Record<string, unknown> | null;

  @Column({ name: 'replied_at', type: 'timestamptz', nullable: true }) repliedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}
