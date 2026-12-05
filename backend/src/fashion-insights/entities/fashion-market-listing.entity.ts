import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * One eBay listing of a Fashion seller, for the Sales insights dashboard.
 * Seeded from a 3Dsellers export (the baseline), then kept current by the live
 * eBay sync (GetSellerEvents / GetSellerList). Not the listing mirror.
 */
@Entity('fashion_market_listings')
@Index('idx_fml_seller_status', ['sellerId', 'marketplace', 'status'])
export class FashionMarketListing {
  @PrimaryColumn({ name: 'item_id', type: 'varchar', length: 32 })
  itemId!: string;

  @Column({ name: 'seller_id', type: 'varchar', length: 80 })
  sellerId!: string;

  @Column({ type: 'varchar', length: 8 })
  marketplace!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: string;

  @Column({ type: 'text', nullable: true })
  sku!: string | null;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text', nullable: true })
  url!: string | null;

  @Column({ type: 'numeric', precision: 12, scale: 2, nullable: true })
  price!: string | null;

  @Column({ type: 'varchar', length: 3, default: 'USD' })
  currency!: string;

  @Column({ type: 'int', default: 0 })
  quantity!: number;

  @Column({ name: 'quantity_sold', type: 'int', default: 0 })
  quantitySold!: number;

  @Column({ name: 'start_time', type: 'timestamptz', nullable: true })
  startTime!: Date | null;

  @Column({ name: 'end_time', type: 'timestamptz', nullable: true })
  endTime!: Date | null;

  @Column({ name: 'last_sale_at', type: 'timestamptz', nullable: true })
  lastSaleAt!: Date | null;

  @Column({ name: 'category_id', type: 'varchar', length: 20, nullable: true })
  categoryId!: string | null;

  @Column({ name: 'category_path', type: 'text', nullable: true })
  categoryPath!: string | null;

  @Column({
    name: 'category_leaf',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  categoryLeaf!: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  department!: string | null;

  @Column({
    name: 'product_type',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  productType!: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  brand!: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  size!: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  color!: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  condition!: string | null;

  @Column({ name: 'item_location', type: 'varchar', length: 4, nullable: true })
  itemLocation!: string | null;

  @Column({ type: 'text', nullable: true })
  tags!: string | null;

  @Column({ name: 'image_count', type: 'int', default: 0 })
  imageCount!: number;

  @Column({ name: 'specifics_count', type: 'int', default: 0 })
  specificsCount!: number;

  @Column({ name: 'watch_count', type: 'int', nullable: true })
  watchCount!: number | null;

  /** `3dsellers` (baseline export) or `ebay` (live sync). */
  @Column({ type: 'varchar', length: 16 })
  source!: string;

  @Column({
    name: 'first_seen_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  firstSeenAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
