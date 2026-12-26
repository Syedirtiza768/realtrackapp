import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Where a location row came from. `omni` = created in Omni Core. */
export type ItemLocationSource = 'omni' | 'sellerpundit' | 'warehouse_sheet';

/**
 * Where one SKU physically sits: a warehouse and, optionally, a bin.
 *
 * Keyed by SKU text, not by inventory_items, because the location systems
 * (SellerPundit / SalvageOS) own stock: importing their SKUs must not create stock
 * items or move quantities through the ledger. `sourceQuantity` is a read-only
 * snapshot of the source system's quantity for display.
 */
@Entity('item_locations')
export class ItemLocation {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  /** The physical stock label (SellerPundit `warehouse_sku`). */
  @Column({ type: 'varchar', length: 160 }) sku!: string;
  /** Product-level SKU or part number the stock label belongs to (SellerPundit `parent_sku`). */
  @Column({ name: 'parent_sku', type: 'varchar', length: 160, nullable: true })
  parentSku!: string | null;
  @Column({ type: 'text', nullable: true }) title!: string | null;
  @Column({ name: 'warehouse_id', type: 'uuid' }) warehouseId!: string;
  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId!: string | null;
  @Column({ name: 'batch_no', type: 'varchar', length: 80, nullable: true })
  batchNo!: string | null;
  @Column({ name: 'source_quantity', type: 'integer', nullable: true })
  sourceQuantity!: number | null;
  @Column({ type: 'varchar', length: 30, default: 'omni' })
  source!: ItemLocationSource;
  /** Id of the row in the source system (SellerPundit warehouse-sku-mapping id). */
  @Column({ name: 'external_id', type: 'varchar', length: 80, nullable: true })
  externalId!: string | null;
  @Column({ name: 'external_synced_at', type: 'timestamptz', nullable: true })
  externalSyncedAt!: Date | null;
  /** Last time a person changed this row in Omni Core. Imports do not overwrite such rows by default. */
  @Column({ name: 'edited_in_omni_at', type: 'timestamptz', nullable: true })
  editedInOmniAt!: Date | null;
  /** Changed in Omni Core and not yet sent back to the source system. */
  @Column({ name: 'needs_push', type: 'boolean', default: false })
  needsPush!: boolean;
  /**
   * Only orders from this moment on are taken off `sourceQuantity` (null = all).
   * The table also has a generated `sku_key` (see warehouse-sheet.util.ts).
   */
  @Column({ name: 'sales_from', type: 'timestamptz', nullable: true })
  salesFrom!: Date | null;
  @Column({ type: 'text', nullable: true }) note!: string | null;
  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export type ItemLocationEventType =
  | 'created'
  | 'moved'
  | 'imported'
  | 'updated';

/** Append-only history of item location changes. */
@Entity('item_location_events')
export class ItemLocationEvent {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  @Column({ name: 'item_location_id', type: 'uuid' }) itemLocationId!: string;
  @Column({ name: 'event_type', type: 'varchar', length: 20 })
  eventType!: ItemLocationEventType;
  @Column({ name: 'from_warehouse_id', type: 'uuid', nullable: true })
  fromWarehouseId!: string | null;
  @Column({ name: 'from_location_id', type: 'uuid', nullable: true })
  fromLocationId!: string | null;
  @Column({ name: 'to_warehouse_id', type: 'uuid', nullable: true })
  toWarehouseId!: string | null;
  @Column({ name: 'to_location_id', type: 'uuid', nullable: true })
  toLocationId!: string | null;
  @Column({
    name: 'from_batch_no',
    type: 'varchar',
    length: 80,
    nullable: true,
  })
  fromBatchNo!: string | null;
  @Column({ name: 'to_batch_no', type: 'varchar', length: 80, nullable: true })
  toBatchNo!: string | null;
  @Column({ type: 'varchar', length: 30 }) source!: string;
  @Column({ type: 'text', nullable: true }) note!: string | null;
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
