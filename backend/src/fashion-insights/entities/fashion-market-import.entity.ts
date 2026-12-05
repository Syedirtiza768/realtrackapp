import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** One uploaded 3Dsellers file (the baseline) and what it loaded. */
@Entity('fashion_market_imports')
export class FashionMarketImport {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'file_name', type: 'varchar', length: 300 })
  fileName!: string;

  /** listings | orders */
  @Column({ type: 'varchar', length: 16, nullable: true })
  kind!: string | null;

  @Column({ name: 'seller_ids', type: 'text', nullable: true })
  sellerIds!: string | null;

  @Column({ type: 'text', nullable: true })
  marketplaces!: string | null;

  @Column({ name: 'row_count', type: 'int', default: 0 })
  rowCount!: number;

  @Column({ name: 'skipped_count', type: 'int', default: 0 })
  skippedCount!: number;

  /** Active listings that were in the baseline before and are not in this file. */
  @Column({ name: 'ended_count', type: 'int', default: 0 })
  endedCount!: number;

  /** When the file was exported (the browser's file date), else upload time. */
  @Column({ name: 'exported_at', type: 'timestamptz', nullable: true })
  exportedAt!: Date | null;

  /** running | completed | failed */
  @Column({ type: 'varchar', length: 16 })
  status!: string;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ name: 'started_at', type: 'timestamptz', default: () => 'now()' })
  startedAt!: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt!: Date | null;
}
