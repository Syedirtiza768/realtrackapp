import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export const LISTING_STATUSES = [
  'pending',
  'live',
  'ended',
  'failed',
  'sold_out',
] as const;
export type VirtualListingStatus = (typeof LISTING_STATUSES)[number];
/** Statuses that hold units and own the SKU on the eBay account. */
export const OPEN_LISTING_STATUSES: VirtualListingStatus[] = ['pending', 'live'];

/** The part of a claim listed on one eBay store. */
@Entity('virtual_store_listings')
export class VirtualStoreListing {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'claim_id', type: 'uuid' })
  claimId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'catalog_product_id', type: 'uuid' })
  catalogProductId!: string;

  @Column({ name: 'store_id', type: 'uuid' })
  storeId!: string;

  @Column({ name: 'ebay_account_id', type: 'uuid' })
  ebayAccountId!: string;

  @Column({ name: 'marketplace_id', type: 'varchar', length: 30 })
  marketplaceId!: string;

  @Column({ name: 'qty_listed', type: 'int', default: 0 })
  qtyListed!: number;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status!: VirtualListingStatus;

  @Column({ name: 'job_id', type: 'uuid', nullable: true })
  jobId!: string | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;

  @Column({ name: 'access_flagged_at', type: 'timestamptz', nullable: true })
  accessFlaggedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
