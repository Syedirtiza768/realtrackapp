import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export const CLAIM_STATUSES = [
  'active',
  'released',
  'expired',
  'sold_out',
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** Units of one catalog product held by one person in their virtual store. */
@Entity('virtual_store_claims')
export class VirtualStoreClaim {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'catalog_product_id', type: 'uuid' })
  catalogProductId!: string;

  @Column({ name: 'qty_claimed', type: 'int' })
  qtyClaimed!: number;

  @Column({ name: 'qty_sold', type: 'int', default: 0 })
  qtySold!: number;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status!: ClaimStatus;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'reminded_at', type: 'timestamptz', nullable: true })
  remindedAt!: Date | null;

  @Column({
    name: 'release_reason',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  releaseReason!: string | null;

  @Column({ name: 'released_by', type: 'uuid', nullable: true })
  releasedBy!: string | null;

  @Column({ name: 'released_at', type: 'timestamptz', nullable: true })
  releasedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
