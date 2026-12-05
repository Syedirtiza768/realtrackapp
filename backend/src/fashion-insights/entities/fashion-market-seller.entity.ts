import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A Fashion eBay seller (login) and the Omni store it is connected as, with
 * the live sync's watermarks.
 */
@Entity('fashion_market_sellers')
export class FashionMarketSeller {
  /** eBay login, lower case (3Dsellers `seller_ebay_seller_id`, Trading GetUser). */
  @PrimaryColumn({ name: 'seller_id', type: 'varchar', length: 80 })
  sellerId!: string;

  @Column({ name: 'store_id', type: 'uuid', nullable: true })
  storeId!: string | null;

  @Column({ name: 'ebay_account_id', type: 'uuid', nullable: true })
  ebayAccountId!: string | null;

  @Column({ name: 'store_name', type: 'varchar', length: 200, nullable: true })
  storeName!: string | null;

  /** When the newest 3Dsellers baseline for this seller was exported. */
  @Column({ name: 'baseline_at', type: 'timestamptz', nullable: true })
  baselineAt!: Date | null;

  /** Listing changes up to this time are applied (live eBay sync watermark). */
  @Column({ name: 'listings_synced_to', type: 'timestamptz', nullable: true })
  listingsSyncedTo!: Date | null;

  /** Omni orders updated up to this time are copied. */
  @Column({ name: 'orders_synced_to', type: 'timestamptz', nullable: true })
  ordersSyncedTo!: Date | null;

  @Column({ name: 'last_sync_at', type: 'timestamptz', nullable: true })
  lastSyncAt!: Date | null;

  /** ok | failed | not_connected */
  @Column({
    name: 'last_sync_status',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  lastSyncStatus!: string | null;

  @Column({ name: 'last_sync_error', type: 'text', nullable: true })
  lastSyncError!: string | null;

  @Column({ name: 'last_sync_changes', type: 'int', default: 0 })
  lastSyncChanges!: number;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
