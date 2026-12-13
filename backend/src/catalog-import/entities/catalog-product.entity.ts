import type {
  ProductAttributes,
  ProductVertical,
} from '../../verticals/vertical.types.js';
import type {
  PimEngineCondition,
  PimPartClass,
  PimProductionType,
  PimReviewState,
  PimStockSource,
} from '../pim/pim-fields.js';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Master catalog product — the single source of truth for all products
 * across all import sources and marketplace channels.
 */
@Entity('catalog_products')
@Index('idx_catalog_sku', ['sku'], { unique: true })
@Index('idx_catalog_mpn', ['mpn'])
@Index('idx_catalog_upc', ['upc'], { unique: true, where: '"upc" IS NOT NULL' })
@Index('idx_catalog_ebay_item_id', ['ebayItemId'], {
  unique: true,
  where: '"ebay_item_id" IS NOT NULL',
})
@Index('idx_catalog_brand_mpn', ['brandNormalized', 'mpnNormalized'])
@Index('idx_catalog_title_normalized', ['titleNormalized'])
@Index('idx_catalog_brand', ['brandNormalized'])
export class CatalogProduct {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /* ── Primary identifiers ───────────────────────────────── */

  @Column({ type: 'text', nullable: true })
  sku!: string | null;

  @Column({ type: 'text', nullable: true })
  mpn!: string | null;

  @Column({ name: 'mpn_normalized', type: 'text', nullable: true })
  mpnNormalized!: string | null;

  @Column({ type: 'text', nullable: true })
  upc!: string | null;

  @Column({ type: 'text', nullable: true })
  ean!: string | null;

  @Column({ name: 'ebay_item_id', type: 'text', nullable: true })
  ebayItemId!: string | null;

  @Column({ type: 'text', nullable: true })
  epid!: string | null;

  /* ── Product details ───────────────────────────────────── */

  @Column({ type: 'text' })
  title!: string;

  @Column({ name: 'title_normalized', type: 'text', nullable: true })
  titleNormalized!: string | null;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text', nullable: true })
  brand!: string | null;

  @Column({ name: 'brand_normalized', type: 'text', nullable: true })
  brandNormalized!: string | null;

  @Column({ name: 'part_type', type: 'text', nullable: true })
  partType!: string | null;

  @Column({ type: 'text', nullable: true })
  placement!: string | null;

  @Column({ type: 'text', nullable: true })
  material!: string | null;

  @Column({ type: 'text', nullable: true })
  features!: string | null;

  @Column({ name: 'country_of_origin', type: 'text', nullable: true })
  countryOfOrigin!: string | null;

  @Column({ name: 'oem_part_number', type: 'text', nullable: true })
  oemPartNumber!: string | null;

  /* ── Pricing & inventory ───────────────────────────────── */

  @Column({ type: 'numeric', precision: 12, scale: 2, nullable: true })
  price!: number | null;

  @Column({ type: 'int', nullable: true })
  quantity!: number | null;

  @Column({ name: 'condition_id', type: 'text', nullable: true })
  conditionId!: string | null;

  @Column({ name: 'condition_label', type: 'text', nullable: true })
  conditionLabel!: string | null;

  @Column({ type: 'numeric', precision: 10, scale: 3, nullable: true })
  weight!: number | null;

  /* ── Category ──────────────────────────────────────────── */

  @Column({ name: 'category_id', type: 'text', nullable: true })
  categoryId!: string | null;

  @Column({ name: 'category_name', type: 'text', nullable: true })
  categoryName!: string | null;

  /* ── Images ────────────────────────────────────────────── */

  @Column({ name: 'image_urls', type: 'text', array: true, default: '{}' })
  imageUrls!: string[];

  /** Set once this product's images have been queued for responsive variant
   * (_thumb/_sm/_medium/_lg) generation — see backfill-catalog-variants. */
  @Column({
    name: 'images_variants_generated_at',
    type: 'timestamptz',
    nullable: true,
  })
  imagesVariantsGeneratedAt!: Date | null;

  /* ── Shipping & policies ───────────────────────────────── */

  @Column({ type: 'text', nullable: true })
  location!: string | null;

  @Column({ type: 'text', nullable: true })
  format!: string | null;

  @Column({ type: 'text', nullable: true })
  duration!: string | null;

  @Column({ name: 'shipping_profile', type: 'text', nullable: true })
  shippingProfile!: string | null;

  @Column({ name: 'return_profile', type: 'text', nullable: true })
  returnProfile!: string | null;

  @Column({ name: 'payment_profile', type: 'text', nullable: true })
  paymentProfile!: string | null;

  /* ── Fitment compatibility (raw JSON) ──────────────────── */

  @Column({ name: 'fitment_data', type: 'jsonb', nullable: true })
  fitmentData!: Record<string, unknown>[] | null;

  /* ── Mandatory listing optimization ───────────────────── */

  @Column({
    name: 'optimization_status',
    type: 'varchar',
    length: 32,
    default: 'pending',
  })
  optimizationStatus!: string;

  @Column({ name: 'optimization_version', type: 'int', default: 0 })
  optimizationVersion!: number;

  @Column({ name: 'optimized_at', type: 'timestamptz', nullable: true })
  optimizedAt!: Date | null;

  @Column({ name: 'source_data_hash', type: 'text', nullable: true })
  sourceDataHash!: string | null;

  @Column({
    name: 'fitment_status',
    type: 'varchar',
    length: 32,
    default: 'pending',
  })
  fitmentStatus!: string;

  @Column({
    name: 'fitment_confidence',
    type: 'numeric',
    precision: 5,
    scale: 4,
    nullable: true,
  })
  fitmentConfidence!: number | null;

  @Column({
    name: 'ebay_validation_status',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  ebayValidationStatus!: string | null;

  @Column({ name: 'optimization_errors', type: 'jsonb', default: () => "'[]'" })
  optimizationErrors!: Record<string, unknown>[];

  @Column({
    name: 'optimization_warnings',
    type: 'jsonb',
    default: () => "'[]'",
  })
  optimizationWarnings!: Record<string, unknown>[];

  @Column({ name: 'optimized_title', type: 'text', nullable: true })
  optimizedTitle!: string | null;

  @Column({ name: 'optimized_description', type: 'text', nullable: true })
  optimizedDescription!: string | null;

  @Column({ name: 'optimization_payload', type: 'jsonb', nullable: true })
  optimizationPayload!: Record<string, unknown> | null;

  @Column({ name: 'fitment_rows', type: 'jsonb', nullable: true })
  fitmentRows!: Record<string, unknown>[] | null;

  @Column({ name: 'donor_vin_decoded', type: 'jsonb', nullable: true })
  donorVinDecoded!: Record<string, unknown> | null;

  @Column({ name: 'donor_vin', type: 'text', nullable: true })
  donorVin!: string | null;

  /** User-entered donor vehicle — independent of donorVinDecoded (VIN-derived). */
  @Column({ name: 'donor_year', type: 'text', nullable: true })
  donorYear!: string | null;

  @Column({ name: 'donor_make', type: 'text', nullable: true })
  donorMake!: string | null;

  @Column({ name: 'donor_model', type: 'text', nullable: true })
  donorModel!: string | null;

  @Column({
    name: 'seo_score',
    type: 'numeric',
    precision: 5,
    scale: 4,
    nullable: true,
  })
  seoScore!: number | null;

  @Column({
    name: 'readiness_score',
    type: 'numeric',
    precision: 5,
    scale: 4,
    nullable: true,
  })
  readinessScore!: number | null;

  @Column({ name: 'manual_review', type: 'boolean', default: false })
  manualReview!: boolean;

  /* ── Source tracking ───────────────────────────────────── */

  @Column({ name: 'pim_stock_source', type: 'text', nullable: true })
  pimStockSource!: PimStockSource | null;

  @Column({ name: 'pim_production_type', type: 'text', nullable: true })
  pimProductionType!: PimProductionType | null;

  @Column({ name: 'pim_produced_on', type: 'date', nullable: true })
  pimProducedOn!: string | null;

  @Column({ name: 'pim_stocked_on', type: 'date', nullable: true })
  pimStockedOn!: string | null;

  @Column({ name: 'pim_part_class', type: 'text', nullable: true })
  pimPartClass!: PimPartClass | null;

  @Column({ name: 'pim_engine_condition', type: 'text', nullable: true })
  pimEngineCondition!: PimEngineCondition | null;

  @Column({ name: 'pim_review_state', type: 'text', default: 'pending' })
  pimReviewState!: PimReviewState;

  @Column({ name: 'pim_review_evidence', type: 'jsonb', default: '{}' })
  pimReviewEvidence!: {
    note?: string;
    submittedBy?: string;
    submittedAt?: string;
    approvedBy?: string;
    approvedAt?: string;
  };

  @Column({ name: 'pim_bin_reference', type: 'text', nullable: true })
  pimBinReference!: string | null;

  @Column({ name: 'source_file', type: 'text', nullable: true })
  sourceFile!: string | null;

  @Column({ name: 'source_row', type: 'int', nullable: true })
  sourceRow!: number | null;

  @Column({ name: 'import_id', type: 'uuid', nullable: true })
  importId!: string | null;

  @Column({ name: 'pipeline_job_id', type: 'uuid', nullable: true })
  pipelineJobId!: string | null;

  @Column({ name: 'team_id', type: 'uuid', nullable: true })
  @Index('idx_catalog_team')
  teamId!: string | null;

  /** Organization and vertical are nullable so existing automotive catalog rows remain valid. */
  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  vertical!: ProductVertical | null;

  @Column({ name: 'vertical_attributes', type: 'jsonb', default: '{}' })
  verticalAttributes!: ProductAttributes;

  @Column({
    name: 'vertical_validation_status',
    type: 'varchar',
    length: 24,
    default: 'draft',
  })
  verticalValidationStatus!: string;

  /* ── Audit columns ─────────────────────────────────────── */

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  /* ── Full-text search vector (managed by DB trigger) ──── */
  @Column({
    type: 'tsvector',
    nullable: true,
    select: false,
  })
  searchVector!: string | null;

  /* ── Catalog workspace typed search (managed by DB trigger) ──
   * trg_catalog_products_search_text keeps both columns current on every
   * insert and update (migration 1792000000002). The application never writes
   * them and does not load them. */
  @Column({
    name: 'search_text',
    type: 'text',
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  searchText!: string | null;

  @Column({
    name: 'search_trgm_count',
    type: 'int',
    nullable: true,
    select: false,
    insert: false,
    update: false,
  })
  searchTrgmCount!: number | null;
}
