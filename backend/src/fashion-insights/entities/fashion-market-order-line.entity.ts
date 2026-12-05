import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * One order line of a Fashion seller, for the Sales insights dashboard.
 * Baseline from a 3Dsellers export (which adds eBay fee and profit), kept
 * current from Omni's own 1-minute eBay order poll. Holds no buyer names,
 * addresses, phone numbers or emails: ship-to country/state and a one-way
 * hash of the buyer's login only.
 */
@Entity('fashion_market_order_lines')
@Index('idx_fmol_seller_date', ['sellerId', 'orderedAt'])
@Index('idx_fmol_order', ['orderId'])
@Index('idx_fmol_item', ['itemId'])
export class FashionMarketOrderLine {
  /** `<eBay order id>:<item id>` — the same key from either source. */
  @PrimaryColumn({ name: 'line_id', type: 'varchar', length: 100 })
  lineId!: string;

  @Column({ name: 'order_id', type: 'varchar', length: 40 })
  orderId!: string;

  @Column({ name: 'seller_id', type: 'varchar', length: 80 })
  sellerId!: string;

  @Column({ type: 'varchar', length: 8 })
  marketplace!: string;

  @Column({ name: 'store_id', type: 'uuid', nullable: true })
  storeId!: string | null;

  @Column({ name: 'ordered_at', type: 'timestamptz' })
  orderedAt!: Date;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @Column({ name: 'shipped_at', type: 'timestamptz', nullable: true })
  shippedAt!: Date | null;

  @Column({ type: 'varchar', length: 30 })
  status!: string;

  @Column({
    name: 'return_status',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  returnStatus!: string | null;

  @Column({ type: 'varchar', length: 3, default: 'USD' })
  currency!: string;

  @Column({ name: 'item_id', type: 'varchar', length: 32, nullable: true })
  itemId!: string | null;

  @Column({ type: 'text', nullable: true })
  sku!: string | null;

  @Column({ type: 'text', nullable: true })
  title!: string | null;

  @Column({ type: 'int', default: 1 })
  quantity!: number;

  @Column({
    name: 'line_total',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
  })
  lineTotal!: string;

  /** Whole-order total (items, shipping, tax), repeated on each line. */
  @Column({
    name: 'order_total',
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
  })
  orderTotal!: string | null;

  /** eBay final value fee for this line, when known. */
  @Column({ type: 'numeric', precision: 12, scale: 2, nullable: true })
  fee!: string | null;

  /** 3Dsellers order profit (before cost of goods), repeated on each line. */
  @Column({ type: 'numeric', precision: 12, scale: 2, nullable: true })
  profit!: string | null;

  /** Whole-order refund, repeated on each line. */
  @Column({ type: 'numeric', precision: 12, scale: 2, default: 0 })
  refund!: string;

  @Column({ name: 'ship_country', type: 'varchar', length: 2, nullable: true })
  shipCountry!: string | null;

  @Column({ name: 'ship_state', type: 'varchar', length: 40, nullable: true })
  shipState!: string | null;

  @Column({ name: 'buyer_key', type: 'varchar', length: 16, nullable: true })
  buyerKey!: string | null;

  @Column({
    name: 'shipping_service',
    type: 'varchar',
    length: 60,
    nullable: true,
  })
  shippingService!: string | null;

  /** `3dsellers`, `omni`, or `both` once the live poll has seen a baseline line. */
  @Column({ type: 'varchar', length: 16 })
  source!: string;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
