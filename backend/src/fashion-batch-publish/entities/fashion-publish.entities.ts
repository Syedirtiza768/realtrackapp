import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  ComplianceDecision,
  ComplianceFix,
  ComplianceIssue,
} from '../fashion-compliance.rules.js';
import type { LiveChange } from '../fashion-live-update.rules.js';

/**
 * Listing state machine:
 * UNPUBLISHED → IMAGES_PROCESSING → IMAGES_READY → [ENRICHING, Publish Studio
 *   only] → COMPLIANCE_CHECK → (NEEDS_REVIEW | BLOCKED | READY) → PUBLISHING →
 *   PUBLISHED | FAILED. SKIPPED = Publish Studio left the row alone (already
 *   live on the store and no update asked for). PAUSED = the AI provider
 *   refused for billing/credit; the row can be run again unchanged.
 */
export const FASHION_PIPELINE_STATES = [
  'UNPUBLISHED',
  'IMAGES_PROCESSING',
  'IMAGES_READY',
  'ENRICHING',
  'COMPLIANCE_CHECK',
  'NEEDS_REVIEW',
  'BLOCKED',
  'READY',
  'PUBLISHING',
  'PUBLISHED',
  'FAILED',
  'SKIPPED',
  'PAUSED',
] as const;
export type FashionPipelineState = (typeof FASHION_PIPELINE_STATES)[number];

export type ImageVariantName =
  | 'original'
  | 'thumb'
  | 'small'
  | 'large'
  | 'ebay_master';

export interface PipelineImage {
  index: number;
  sourceUrl: string;
  hash: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  format: string | null;
  keys: Partial<Record<ImageVariantName, string>>;
  urls: Partial<Record<ImageVariantName, string>>;
  /** below_min (<500px longest side), low_quality (<1600px). */
  flags: string[];
  /** Set when the image is left out of the eBay set, with the reason code. */
  excluded: { code: string; reason: string } | null;
  error: string | null;
  /** True when the S3 objects already existed (idempotent re-run). */
  reused?: boolean;
}

export interface AiSuggestion {
  before: { title: string; description: string | null; brand: string | null };
  after: { title: string; description: string | null; brand: string | null };
  rationale: string;
  model: string | null;
  status: 'pending' | 'applied' | 'rejected' | 'edited';
  createdAt: string;
}

/** One row per Fashion catalog product: its current place in the pipeline. */
@Entity('fashion_listing_pipeline')
@Index('idx_flp_org_state', ['organizationId', 'state'])
export class FashionListingPipeline {
  @PrimaryColumn({ name: 'catalog_product_id', type: 'uuid' })
  catalogProductId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 24, default: 'UNPUBLISHED' })
  state!: FashionPipelineState;

  /** Batch currently working on this listing; null when at rest. */
  @Column({ name: 'active_batch_id', type: 'uuid', nullable: true })
  activeBatchId!: string | null;

  @Column({ name: 'last_batch_id', type: 'uuid', nullable: true })
  lastBatchId!: string | null;

  @Column({
    name: 'compliance_result',
    type: 'varchar',
    length: 16,
    nullable: true,
  })
  complianceResult!: ComplianceDecision | null;

  @Column({ name: 'risk_score', type: 'int', nullable: true })
  riskScore!: number | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  issues!: ComplianceIssue[];

  @Column({ type: 'jsonb', default: () => "'[]'" })
  fixes!: ComplianceFix[];

  @Column({ type: 'jsonb', nullable: true })
  suggestion!: AiSuggestion | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  images!: PipelineImage[];

  /** Raw vision verdict, cached by `visionFingerprint` to avoid re-paying. */
  @Column({ name: 'vision_result', type: 'jsonb', nullable: true })
  visionResult!: Record<string, unknown> | null;

  @Column({
    name: 'vision_fingerprint',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  visionFingerprint!: string | null;

  /** S3 URLs of the eBay JPEG masters, in listing order (first = main photo). */
  @Column({
    name: 'ebay_master_urls',
    type: 'text',
    array: true,
    default: '{}',
  })
  ebayMasterUrls!: string[];

  /** eBay Picture Services URLs returned for the masters at publish time. */
  @Column({
    name: 'ebay_image_urls',
    type: 'text',
    array: true,
    default: '{}',
  })
  ebayImageUrls!: string[];

  @Column({ name: 'checked_at', type: 'timestamptz', nullable: true })
  checkedAt!: Date | null;

  @Column({ name: 'approved_by_user_id', type: 'uuid', nullable: true })
  approvedByUserId!: string | null;

  @Column({ name: 'publish_attempt', type: 'int', default: 0 })
  publishAttempt!: number;

  @Column({ name: 'listing_job_id', type: 'uuid', nullable: true })
  listingJobId!: string | null;

  @Column({ name: 'ebay_account_id', type: 'uuid', nullable: true })
  ebayAccountId!: string | null;

  @Column({ name: 'marketplace_id', type: 'varchar', length: 30, nullable: true })
  marketplaceId!: string | null;

  @Column({ name: 'ebay_item_id', type: 'text', nullable: true })
  ebayItemId!: string | null;

  @Column({ name: 'ebay_offer_id', type: 'text', nullable: true })
  ebayOfferId!: string | null;

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;

  /** Publish Studio: enrichment used by the last check. */
  @Column({ name: 'enrichment_id', type: 'uuid', nullable: true })
  enrichmentId!: string | null;

  /**
   * Publish Studio "update live listing": the eBay inventory item and offer as
   * they were before the revise, for rollback.
   */
  @Column({ name: 'live_snapshot', type: 'jsonb', nullable: true })
  liveSnapshot!: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export type FashionBatchMode = 'next_n' | 'studio';

export type FashionBatchStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'cancelled'
  /** Studio multi-store: a later target, started when the previous one completes. */
  | 'waiting';

/** eBay business policy IDs and merchant location chosen for a Studio target (empty = store default). */
export interface StudioPolicyOverrides {
  fulfillmentPolicyId?: string;
  paymentPolicyId?: string;
  returnPolicyId?: string;
  /** eBay merchant location key (Inventory API), e.g. a Karachi warehouse. */
  merchantLocationKey?: string;
}

@Entity('fashion_publish_batches')
@Index('idx_fpb_org_created', ['organizationId', 'createdAt'])
export class FashionPublishBatch {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'requested_by_user_id', type: 'uuid' })
  requestedByUserId!: string;

  @Column({ name: 'requested_size', type: 'int' })
  requestedSize!: number;

  @Column({ name: 'dry_run', type: 'boolean', default: true })
  dryRun!: boolean;

  @Column({ name: 'ebay_account_id', type: 'uuid', nullable: true })
  ebayAccountId!: string | null;

  @Column({ name: 'marketplace_id', type: 'varchar', length: 30, nullable: true })
  marketplaceId!: string | null;

  /** Reviewer who confirmed authenticity for listings that pass compliance. */
  @Column({ name: 'confirmed_by_user_id', type: 'uuid', nullable: true })
  confirmedByUserId!: string | null;

  @Column({ type: 'varchar', length: 16, default: 'queued' })
  status!: FashionBatchStatus;

  /** next_n = "Publish next N" picker; studio = Publish Studio explicit SKUs. */
  @Column({ type: 'varchar', length: 16, default: 'next_n' })
  mode!: FashionBatchMode;

  /** Studio: rows already live on the store that the operator chose to revise. */
  @Column({
    name: 'update_live_product_ids',
    type: 'uuid',
    array: true,
    default: '{}',
  })
  updateLiveProductIds!: string[];

  /** Studio: the run that this one re-checks after fixes, if any. */
  @Column({ name: 'parent_batch_id', type: 'uuid', nullable: true })
  parentBatchId!: string | null;

  /** Studio: shared by every store/marketplace target started together. */
  @Column({ name: 'run_group_id', type: 'uuid', nullable: true })
  runGroupId!: string | null;

  /** Studio: the waiting target that starts when this one completes. */
  @Column({ name: 'next_batch_id', type: 'uuid', nullable: true })
  nextBatchId!: string | null;

  /** Studio: shipping/payment/return policy IDs for this target. */
  @Column({ name: 'policy_overrides', type: 'jsonb', default: () => "'{}'" })
  policyOverrides!: StudioPolicyOverrides;

  /** Studio waiting target: the listings it will pick when it starts. */
  @Column({
    name: 'requested_product_ids',
    type: 'uuid',
    array: true,
    default: '{}',
  })
  requestedProductIds!: string[];

  /** Studio: Claude answers the issues it can (sets values, confirms notes). */
  @Column({ name: 'ai_fix', type: 'boolean', default: false })
  aiFix!: boolean;

  /** Studio: automatic AI-fix follow-up number (0 = the run a person started). */
  @Column({ name: 'ai_fix_round', type: 'int', default: 0 })
  aiFixRound!: number;

  /**
   * Studio: no Claude call and no AI changes (2026-12-03). On a live run the
   * person who starts it confirms authenticity instead (confirmedByUserId).
   */
  @Column({ name: 'skip_ai', type: 'boolean', default: false })
  skipAi!: boolean;

  /** Studio: a listing already live on the store is updated, or left alone. */
  @Column({ name: 'on_existing', type: 'varchar', length: 8, default: 'skip' })
  onExisting!: 'skip' | 'update';

  /** Studio: the parts an update sends (see LIVE_UPDATE_FIELDS); empty = default. */
  @Column({ name: 'update_fields', type: 'text', array: true, default: '{}' })
  updateFields!: string[];

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** Listing membership in a batch, with the outcome this batch produced. */
@Entity('fashion_publish_batch_items')
@Index('uq_fpbi_batch_product', ['batchId', 'catalogProductId'], {
  unique: true,
})
@Index('idx_fpbi_product', ['catalogProductId'])
export class FashionPublishBatchItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'batch_id', type: 'uuid' })
  batchId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'catalog_product_id', type: 'uuid' })
  catalogProductId!: string;

  /** Stable pick order within the batch. */
  @Column({ type: 'int' })
  position!: number;

  @Column({ type: 'varchar', length: 24, default: 'UNPUBLISHED' })
  state!: FashionPipelineState;

  @Column({
    name: 'compliance_result',
    type: 'varchar',
    length: 16,
    nullable: true,
  })
  complianceResult!: ComplianceDecision | null;

  @Column({ name: 'risk_score', type: 'int', nullable: true })
  riskScore!: number | null;

  @Column({ name: 'issue_codes', type: 'text', array: true, default: '{}' })
  issueCodes!: string[];

  @Column({ name: 'ebay_item_id', type: 'text', nullable: true })
  ebayItemId!: string | null;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  /** Studio: the AI fixer changed this listing in this batch (re-check follows). */
  @Column({ name: 'ai_fixed', type: 'boolean', default: false })
  aiFixed!: boolean;

  /** Studio: what this run did (or, check-only, would do) on the store. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  action!: 'create' | 'update' | null;

  /** Studio update: before and after of every part it changes. */
  @Column({ type: 'jsonb', nullable: true })
  changes!: LiveChange[] | null;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * One Claude check + enrichment of a Fashion canonical (catalog product).
 * Reused, with no new API call, while the canonical's fingerprint matches
 * either `fingerprint` (source state it was made from) or `appliedFingerprint`
 * (state after it was written to the catalog).
 */
@Entity('fashion_enrichments')
@Index('idx_fe_product_created', ['catalogProductId', 'createdAt'])
export class FashionEnrichment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'catalog_product_id', type: 'uuid' })
  catalogProductId!: string;

  @Column({ type: 'varchar', length: 64 })
  fingerprint!: string;

  @Column({ name: 'applied_fingerprint', type: 'varchar', length: 64, nullable: true })
  appliedFingerprint!: string | null;

  @Column({ name: 'prompt_version', type: 'varchar', length: 40 })
  promptVersion!: string;

  @Column({ type: 'varchar', length: 60 })
  model!: string;

  /** ok = usable result; failed = the call or its JSON failed. */
  @Column({ type: 'varchar', length: 12 })
  status!: 'ok' | 'failed';

  @Column({ type: 'varchar', length: 12, nullable: true })
  verdict!: string | null;

  @Column({ type: 'varchar', length: 8, nullable: true })
  confidence!: string | null;

  /** Validated model output (see fashion-enrichment.service.ts EnrichmentOutput). */
  @Column({ type: 'jsonb', nullable: true })
  output!: Record<string, unknown> | null;

  /** Web pages the model searched, {url, title}. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  citations!: Array<{ url: string; title: string | null }>;

  @Column({ type: 'jsonb', nullable: true })
  usage!: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ name: 'applied_fields', type: 'text', array: true, default: '{}' })
  appliedFields!: string[];

  /** Catalog values before the enrichment was written, for rollback. */
  @Column({ name: 'before_values', type: 'jsonb', nullable: true })
  beforeValues!: Record<string, unknown> | null;

  @Column({ name: 'applied_at', type: 'timestamptz', nullable: true })
  appliedAt!: Date | null;

  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId!: string | null;

  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Per-organization override of the compliance rule lists. */
@Entity('fashion_compliance_configs')
export class FashionComplianceConfigRow {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  config!: Record<string, unknown>;

  @Column({ name: 'updated_by_user_id', type: 'uuid', nullable: true })
  updatedByUserId!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
