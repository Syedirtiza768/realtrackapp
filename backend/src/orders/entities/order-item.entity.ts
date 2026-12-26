import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Order } from './order.entity.js';

@Entity('order_items')
@Index('idx_order_item_order', ['orderId'])
@Index('idx_order_item_listing', ['listingId'])
export class OrderItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId!: string;

  @ManyToOne(() => Order, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'order_id' })
  order!: Order;

  @Column({ name: 'listing_id', type: 'uuid', nullable: true })
  listingId!: string | null;

  @Column({
    name: 'external_item_id',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  externalItemId!: string | null;

  /**
   * Channel listing number the line sold from (eBay item number / legacyItemId).
   * externalItemId stays eBay's lineItemId — shipping fulfillment sends that back.
   */
  @Index('idx_order_item_external_listing', {
    where: '"external_listing_id" IS NOT NULL',
  })
  @Column({
    name: 'external_listing_id',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  externalListingId!: string | null;

  /** eBay's sale number of the line; its feedback page is opened with it. */
  @Column({
    name: 'transaction_id',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  transactionId!: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  sku!: string | null;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'integer', default: 1 })
  quantity!: number;

  @Column({ name: 'unit_price', type: 'numeric', precision: 10, scale: 2 })
  unitPrice!: string;

  @Column({ name: 'total_price', type: 'numeric', precision: 10, scale: 2 })
  totalPrice!: string;

  @Column({ type: 'boolean', default: false })
  fulfilled!: boolean;

  /** SKU-master row this line consumes (set by StockModule allocation). */
  @Column({ name: 'inventory_item_id', type: 'uuid', nullable: true })
  inventoryItemId!: string | null;

  /**
   * unmatched | reserved | picked | awaiting_procurement | backorder | dropshipped |
   * shipped | released — maintained by StockModule (OrderStockService).
   */
  @Column({ name: 'stock_status', type: 'varchar', length: 24, nullable: true })
  stockStatus!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
