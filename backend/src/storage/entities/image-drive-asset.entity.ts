import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ImageDriveFolder } from './image-drive-folder.entity.js';

const UPLOADED = `coalesce(a.google_uploaded_at, a.created_at)`;

/**
 * SQL: the time a photo counts for, for a query that names the photo `a`: when
 * it was uploaded to Google Drive, or to Image Drive if it did not come from
 * there. A photo uploaded on another day than its Google Drive day folder says
 * counts for that folder's day, at noon so that it is the same day for viewers
 * in other time zones. Not for telling new photos from read ones: a photo can be
 * copied days after its upload, so that needs `created_at`.
 */
export const PHOTO_DATE = `(CASE
  WHEN a.google_day <> (${UPLOADED} AT TIME ZONE 'Asia/Karachi')::date
  THEN (a.google_day + time '12:00') AT TIME ZONE 'Asia/Karachi'
  ELSE ${UPLOADED} END)`;

@Entity('image_drive_assets')
@Index('idx_image_drive_assets_folder', ['folderId'])
@Index('idx_image_drive_assets_folder_s3key', ['folderId', 's3Key'], {
  unique: true,
  where: '"deleted_at" IS NULL',
})
export class ImageDriveAsset {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'folder_id', type: 'uuid' })
  folderId!: string;

  @ManyToOne(() => ImageDriveFolder, (folder) => folder.assets, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'folder_id' })
  folder!: ImageDriveFolder;

  @Column({ type: 'text' })
  filename!: string;

  @Column({ name: 's3_key', type: 'text' })
  s3Key!: string;

  @Column({ name: 'cdn_url', type: 'text' })
  cdnUrl!: string;

  @Column({ name: 's3_key_thumb', type: 'text', nullable: true })
  s3KeyThumb!: string | null;

  @Column({ name: 's3_key_medium', type: 'text', nullable: true })
  s3KeyMedium!: string | null;

  @Column({ name: 'mime_type', type: 'varchar', length: 50, nullable: true })
  mimeType!: string | null;

  @Column({ name: 'file_size_bytes', type: 'bigint', default: 0 })
  fileSizeBytes!: number;

  @Column({ type: 'int', nullable: true })
  width!: number | null;

  @Column({ type: 'int', nullable: true })
  height!: number | null;

  @Column({ type: 'text', nullable: true })
  blurhash!: string | null;

  /** When it was saved in Image Drive; for a synced photo, when it was copied. */
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** When it was uploaded to Google Drive; null if it is not known from there. */
  @Column({ name: 'google_uploaded_at', type: 'timestamptz', nullable: true })
  googleUploadedAt!: Date | null;

  /** The day of its Google Drive day folder (`28 DEC 2026`); null if it is in none. */
  @Column({ name: 'google_day', type: 'date', nullable: true })
  googleDay!: string | null;

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;
}
