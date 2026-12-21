import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * - imported: copied into Image Drive by the sync
 * - existing: the same photo was already there (uploaded by hand, or deleted there)
 * - skipped: can never be imported (too large)
 * - failed: tried and not imported yet; retried up to MAX_ATTEMPTS
 */
export type GoogleDriveSyncFileStatus =
  | 'imported'
  | 'existing'
  | 'skipped'
  | 'failed';

/**
 * One row per Google Drive photo the sync has dealt with. Kept even after the
 * photo is deleted from Image Drive, so a deleted photo does not come back.
 */
@Entity('google_drive_sync_files')
@Index('idx_google_drive_sync_files_status', ['status'])
export class GoogleDriveSyncFile {
  @PrimaryColumn({ name: 'google_file_id', type: 'varchar', length: 128 })
  googleFileId!: string;

  @Column({ name: 'drive_path', type: 'text' })
  drivePath!: string;

  @Column({ name: 'part_number', type: 'text' })
  partNumber!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: GoogleDriveSyncFileStatus;

  @Column({ name: 'asset_id', type: 'uuid', nullable: true })
  assetId!: string | null;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
