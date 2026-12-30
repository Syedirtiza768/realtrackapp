import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { In, Repository } from 'typeorm';
import { QueryFailedError } from 'typeorm';
import * as fs from 'node:fs';
import sharp from 'sharp';
import { OpenAiService } from '../../common/openai/openai.service.js';
import { sanitizeJson } from '../../common/openai/json-sanitizer.js';
import { VisionEnrichmentPipeline } from '../../common/openai/pipelines/vision-enrichment.pipeline.js';
import type { VisionEnrichmentResult } from '../../common/openai/pipelines/vision-enrichment.pipeline.js';
import { estimateCost } from '../../common/openai/openai.types.js';
import { EbayMvlService } from '../../fitment/ebay-mvl.service.js';
import {
  ListingRecord,
  ListingOrigin,
} from '../../listings/listing-record.entity.js';
import { CatalogProduct } from '../../catalog-import/entities/catalog-product.entity.js';
import { ImageAsset } from '../../storage/entities/image-asset.entity.js';
import { StorageService } from '../../storage/storage.service.js';
import { ImageDriveService } from '../../storage/image-drive.service.js';
import { ImageOptimizerService } from '../image-enrichment/image-optimizer.service.js';
import {
  ECU_IDENTIFICATION_PROMPT,
  isEcuPartType,
} from '../../common/openai/prompts/ecu-identification.prompt.js';
import {
  AUTOMOTIVE_OEM_BRANDS,
  SKU_PREFIX,
} from '../constants/automotive-oem-brands.js';
import { EbayBrowseApiService } from '../../channels/ebay/ebay-browse-api.service.js';
import { derivePartNameFromTitle } from '../../listings/utils/derive-part-name-from-title.js';

/** Minimum saved photos required for photo-first part identification. */
export const PART_LOOKUP_MIN_VISION_IMAGES = 2;

export interface PartLookupResult {
  partName?: string;
  brand?: string;
  /** Vehicle model line (e.g. Camry) — not the AI model slug */
  model?: string;
  /** Vehicle make from live eBay fitment (e.g. Audi) — distinct from brand */
  make?: string;
  /** Donor / fitment year (or start of a year range) from live eBay listings */
  year?: string;
  category?: string;
  note?: string;
  partNumber?: string;
  confidence?: 'high' | 'medium' | 'low';
  mvlMatched?: boolean;
  source: 'ebay_browse' | 'oem_text' | 'vision';
  /** OpenRouter model slug used for the successful lookup */
  aiModel: string;
  visionModel?: string;
  estimatedCostUsd: number;
  fallbackUsed: boolean;
}

export interface PartLookupDto {
  partNumber: string;
  brand?: string;
  /** Vehicle make entered by the operator; separate from an aftermarket brand. */
  vehicleMake?: string;
  vin?: string;
  /** CDN URLs from uploaded listing images — required for automatic vision fallback */
  imageUrls?: string[];
  /** Part type hint (e.g. "OEM", "ECU", "TCM") — used to select specialised vision prompts */
  partType?: string;
}

export interface CreateIntakePartDto {
  sku?: string;
  partNumber: string;
  brand: string;
  partType: 'OEM' | 'Aftermarket' | 'Salvage';
  conditionId: string;
  vehicleMake?: string;
  price: number;
  quantity?: number;
  imageUrls?: string[];
  uploadedAssetIds?: string[];
  title?: string;
  categoryName?: string;
  description?: string;
  teamId?: string;
  location?: string;
  weight?: number;
}

export interface PartLookupPricingEstimate {
  oemModel: string;
  visionModel: string;
  recommendedStack: string;
  assumptions: {
    oemPromptTokens: number;
    oemCompletionTokens: number;
    visionPromptTokens: number;
    visionCompletionTokens: number;
    visionFallbackRate: number;
  };
  perLookupUsd: {
    oemTextOnly: number;
    visionFallback: number;
    /** OEM attempt + vision on same part (worst-case single part) */
    oemPlusVision: number;
  };
  bulk15000PartsUsd: {
    /** All parts identified on first OEM text call */
    allOemSuccess: number;
    /** ~10% need vision fallback after OEM attempt */
    typicalWithVisionFallback: number;
    /** Every part: OEM attempt fails → vision (maximum spend) */
    worstCase: number;
  };
}

/** Live benchmark medians (scripts/model-comparison/run-part-lookup-comparison.mjs, 2026-06) */
const MEASURED_OEM_LOOKUP_USD: Record<string, number> = {
  'openai/gpt-4o-mini': 0.000091,
  'google/gemini-2.5-flash': 0.000414,
  'openai/gpt-4.1-mini': 0.000265,
};

const PART_LOOKUP_SYSTEM_PROMPT = `You are an automotive parts identification specialist.
Given a part number or OEM number, infer the most likely part details for an eBay Motors listing.
Return ONLY valid JSON with these keys (use empty string when unknown):
{
  "partName": "human-readable part name with position if known",
  "brand": "vehicle or parts brand (OEM manufacturer, not aftermarket unless clearly an aftermarket number)",
  "model": "primary vehicle model line if identifiable from the part number pattern",
  "category": "eBay-oriented category hint e.g. Brakes, Engine Cooling, Lighting",
  "note": "2-4 sentences: condition assumptions (used OEM), fitment hints, interchange notes, seller-facing details for listing enrichment",
  "confidence": "high|medium|low"
}
Rules:
- Never fabricate exact cross-reference numbers.
- Mercedes A-numbers, BMW numbers, Toyota/Lexus formats should inform brand/model.
- When a target vehicle make is supplied, do not infer a part from listings that identify a different make.
- Chassis codes must match year ranges (Lexus RX AL20 = 2015–2022; AL10 = 2009–2015). Never mix generation codes with incompatible years.
- Interior/trim parts: mention placement, color/finish, and verify-part-number guidance in the note.
- If uncertain, use lower confidence and leave fields empty rather than guessing wildly.
- The note field must be ready to paste into a listing form as additional seller details.
- TITLE RULE: partName is for used OEM parts — do NOT include "New" in partName. Use neutral wording (no condition word) or "Used"/"OEM Used".`;

const SINGLE_LISTING_VISION_PROMPT = `Analyze ALL provided photos of this automotive part for a single eBay Motors listing.
Use the seller hints together with what you see in the images — do not rely on text hints alone when photos contradict them.

Seller hints:
- Part number / OEM: {partNumberHint}
- {brandHint}
- Target vehicle make (when known): {vehicleMakeHint}

You MUST verify image coverage across the set:
- hasLabelShot: at least ONE image clearly shows a part number stamp, OEM label, barcode, or manufacturer tag
- hasOverallShot: at least ONE other image shows the whole part assembly in context (not only a tight label crop)

Return ONLY valid JSON:
{
  "partName": "SEO-friendly eBay title part name (specific, with placement/position if known, max ~80 chars worth of clarity)",
  "brand": "manufacturer/brand (prefer hint when visible on label)",
  "model": "vehicle model line if visible on label or strongly inferable",
  "category": "eBay Motors category e.g. Brakes, Engine Cooling, Lighting",
  "partNumber": "best visible MPN/OEM from images (empty string if not readable)",
  "note": "2-4 sentences of SEO-friendly seller notes: condition, fitment hints, interchange/cross-ref context, keywords buyers search for. Plain text, no HTML.",
  "confidence": "high|medium|low",
  "imageCoverage": {
    "hasLabelShot": true,
    "hasOverallShot": true
  },
  "visibleText": ["all readable text from labels/stamps"]
}

Rules:
- Combine OEM hint, brand hint, and visible label/overall photos for identification
- Do NOT invent part numbers — only report clearly visible numbers
- Set confidence to low if identification is uncertain
- imageCoverage must reflect what is actually in the photos
- The note must be accurate, seller-facing, and ready to paste into a listing description
- TITLE RULE: partName is for used OEM parts — do NOT include "New" in partName. Use neutral wording (no condition word) or "Used"/"OEM Used".`;

const NON_VEHICLE_PART_LOOKUP_BRANDS = new Set([
  'acdelco',
  'bosch',
  'continental',
  'delphi',
  'denso',
  'genuineoem',
  'mopar',
  'motorcraft',
  'valeo',
]);

const PART_LOOKUP_VEHICLE_MAKES = [
  ...AUTOMOTIVE_OEM_BRANDS.filter(
    (make) =>
      !NON_VEHICLE_PART_LOOKUP_BRANDS.has(
        make.toLowerCase().replace(/[^a-z0-9]/g, ''),
      ),
  ),
  // The Add Part brand list intentionally omits some legacy marques.
  'Plymouth',
  'Pontiac',
  'Oldsmobile',
  'Mercury',
  'Saturn',
  'Scion',
  'Saab',
];

function normalizeVehicleMake(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (normalized === 'vw') return 'volkswagen';
  if (normalized === 'chevy') return 'chevrolet';
  if (normalized === 'mercedes') return 'mercedes benz';
  return normalized;
}

function extractVehicleMakeEvidence(value: string): string[] {
  const normalized = ` ${normalizeVehicleMake(value)} `;
  return PART_LOOKUP_VEHICLE_MAKES.map(normalizeVehicleMake).filter((make) =>
    normalized.includes(` ${make} `),
  );
}

@Injectable()
export class SingleListingFormService {
  private readonly logger = new Logger(SingleListingFormService.name);

  constructor(
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    @InjectRepository(CatalogProduct)
    private readonly catalogProductRepo: Repository<CatalogProduct>,
    @InjectRepository(ImageAsset)
    private readonly imageAssetRepo: Repository<ImageAsset>,
    private readonly openAi: OpenAiService,
    private readonly config: ConfigService,
    private readonly mvl: EbayMvlService,
    private readonly visionPipeline: VisionEnrichmentPipeline,
    private readonly storageService: StorageService,
    private readonly imageDriveService: ImageDriveService,
    private readonly imageOptimizer: ImageOptimizerService,
    private readonly browseApi: EbayBrowseApiService,
    @InjectQueue('listing-optimization')
    private readonly listingOptimizationQueue: Queue,
  ) {}

  getLookupPricing(): PartLookupPricingEstimate {
    const oemModel =
      this.config.get<string>('OPENAI_MODEL_TEXT') ||
      this.config.get<string>('OPENAI_CHAT_MODEL', 'openai/gpt-4o-mini');
    const visionModel =
      this.config.get<string>('OPENAI_VISION_MODEL') ||
      'google/gemini-2.5-flash';

    const assumptions = {
      oemPromptTokens: 650,
      oemCompletionTokens: 350,
      visionPromptTokens: 2800,
      visionCompletionTokens: 650,
      visionFallbackRate: 0.1,
    };

    const oemTextOnly =
      MEASURED_OEM_LOOKUP_USD[oemModel] ??
      estimateCost(
        oemModel,
        assumptions.oemPromptTokens,
        assumptions.oemCompletionTokens,
      );

    const visionFallback = estimateCost(
      visionModel,
      assumptions.visionPromptTokens,
      assumptions.visionCompletionTokens,
    );

    const oemPlusVision = oemTextOnly + visionFallback;
    const allOemSuccess = oemTextOnly * 15_000;
    const fallbackCount = Math.round(15_000 * assumptions.visionFallbackRate);
    const typicalWithVisionFallback =
      oemTextOnly * 15_000 + visionFallback * fallbackCount;
    const worstCase = oemPlusVision * 15_000;

    const roundUsd = (n: number) => Math.round(n * 100) / 100;
    const roundMicro = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

    return {
      oemModel,
      visionModel,
      recommendedStack:
        'OEM text: openai/gpt-4o-mini (OPENAI_MODEL_TEXT) · Vision fallback: google/gemini-2.5-flash (OPENAI_VISION_MODEL)',
      assumptions,
      perLookupUsd: {
        oemTextOnly: roundMicro(oemTextOnly),
        visionFallback: roundMicro(visionFallback),
        oemPlusVision: roundMicro(oemPlusVision),
      },
      bulk15000PartsUsd: {
        allOemSuccess: roundUsd(allOemSuccess),
        typicalWithVisionFallback: roundUsd(typicalWithVisionFallback),
        worstCase: roundUsd(worstCase),
      },
    };
  }

  async createIntakePart(
    dto: CreateIntakePartDto,
  ): Promise<{ listing: ListingRecord }> {
    const partNumber = this.sanitizePartNumber(dto.partNumber);
    const brand = dto.brand?.trim();
    if (!partNumber) {
      throw new BadRequestException('partNumber is required');
    }
    if (!brand) {
      throw new BadRequestException('brand is required');
    }

    const rawImageUrls = (dto.imageUrls ?? [])
      .map((u) => u.trim())
      .filter(Boolean);

    const generatedSku = !dto.sku?.trim();
    let sku = dto.sku?.trim() || (await this.allocateSku());

    // Never let a raw temp/ upload URL land in itemPhotoUrl/image_urls — it
    // gets purged by the daily storage-cleanup job within 24h if nothing else
    // confirms it. mirrorRemoteImageUrls is a no-op for already-durable URLs.
    const imageUrls =
      rawImageUrls.length > 0
        ? await this.storageService.mirrorRemoteImageUrls(
            rawImageUrls,
            `warehouse-intake/${sku}`,
          )
        : rawImageUrls;
    const qty = dto.quantity ?? 1;
    const priceNum = dto.price;
    const priceStr = priceNum.toFixed(2);
    const placeholderTitle = this.stripTitleSpecialChars(
      `${brand} ${partNumber}`,
    ).slice(0, 80);
    const title = dto.title?.trim() || placeholderTitle;
    let listing: ListingRecord | null = null;
    let sourceRowNumber = 0;
    for (let attempt = 1; attempt <= 3; attempt++) {
      sourceRowNumber = await this.allocateIntakeSourceRow();
      try {
        listing = await this.listingRepo.save(
          this.listingRepo.create({
            customLabelSku: sku,
            cBrand: brand,
            cType: dto.partType,
            cOeOemPartNumber: partNumber,
            cManufacturerPartNumber: partNumber,
            itemPhotoUrl: imageUrls.length > 0 ? imageUrls.join('|') : null,
            title,
            description: dto.description?.trim() || null,
            categoryName: dto.categoryName?.trim() || null,
            conditionId: dto.conditionId,
            extractedMake: dto.vehicleMake?.trim() || null,
            startPrice: priceStr,
            startPriceNum: priceNum,
            quantity: String(qty),
            quantityNum: qty,
            status: 'draft',
            sourceFileName: 'warehouse-intake',
            sourceFilePath: 'warehouse-intake',
            origin: ListingOrigin.ADD_PART,
            sheetName: 'intake',
            sourceRowNumber,
            marketplace: 'US',
            teamId: dto.teamId || null,
            location: dto.location?.trim() || null,
            weight: dto.weight ?? null,
          }),
        );
        break;
      } catch (err) {
        if (!this.isUniqueViolation(err) || attempt === 3) {
          if (this.isUniqueViolation(err)) {
            throw new ConflictException(
              'This part could not be saved because its generated inventory identifiers collided. Please try again.',
            );
          }
          throw err;
        }
        if (generatedSku && this.isSkuUniqueViolation(err)) {
          sku = await this.allocateSku();
        }
      }
    }
    if (!listing) {
      throw new ConflictException(
        'This part could not be saved because its generated inventory identifiers collided. Please try again.',
      );
    }

    // Create corresponding catalog product so exports and templates work
    let catalogProduct: CatalogProduct | null = null;
    try {
      catalogProduct = await this.catalogProductRepo.save(
        this.catalogProductRepo.create({
          sku,
          title,
          description: dto.description?.trim() || null,
          brand,
          brandNormalized: brand.toLowerCase().trim(),
          mpn: partNumber,
          mpnNormalized: partNumber.toLowerCase().replace(/[\s\-]/g, ''),
          oemPartNumber: partNumber,
          partType: dto.partType,
          categoryId: null,
          categoryName: dto.categoryName?.trim() || null,
          conditionId: dto.conditionId,
          price: priceNum,
          quantity: qty,
          imageUrls,
          sourceFile: 'warehouse-intake',
          sourceRow: sourceRowNumber,
          teamId: dto.teamId || null,
          location: dto.location?.trim() || null,
        }),
      );
    } catch (err) {
      this.logger.warn(
        `Failed to create catalog product for SKU ${sku}: ${err}`,
      );
    }

    if (dto.uploadedAssetIds?.length) {
      const assets = await this.imageAssetRepo.find({
        where: { id: In(dto.uploadedAssetIds) },
      });

      for (const asset of assets) {
        if (this.storageService.isTempKey(asset.s3Key)) {
          try {
            const newKey = await this.storageService.confirmUpload(
              asset.s3Key,
              listing.id,
              asset.id,
            );
            asset.s3Key = newKey;
            asset.cdnUrl = this.storageService.getCdnUrl(newKey);
          } catch (err) {
            this.logger.warn(
              `Failed to move temp asset ${asset.id} to originals/: ${err}`,
            );
          }
        }
        asset.listingId = listing.id;
      }

      await this.imageAssetRepo.save(assets);
    }

    // Pull existing images from Image Drive if listing has none
    if (!listing.itemPhotoUrl?.trim()) {
      try {
        const driveImages =
          await this.imageDriveService.findByPartNumber(partNumber);
        if (driveImages.length > 0) {
          const urls = driveImages.map((img) => img.cdnUrl).slice(0, 24);
          listing.itemPhotoUrl = urls.join('|');
          await this.listingRepo.save(listing);
          this.logger.log(
            `Auto-attached ${urls.length} image(s) from Image Drive for part ${partNumber}`,
          );

          if (catalogProduct) {
            catalogProduct.imageUrls = urls;
            await this.catalogProductRepo.save(catalogProduct);
          }
        }
      } catch (err) {
        this.logger.warn(
          `Image Drive lookup failed for ${partNumber}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    const enqueueOptimization = async (): Promise<void> => {
      const productId = catalogProduct?.id;
      if (!productId) return;
      try {
        await this.listingOptimizationQueue.add(
          'optimize-product',
          { productId, marketplace: 'US' },
          {
            jobId: `intake-optimization-${sku}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 30_000 },
          },
        );
      } catch (err) {
        this.logger.warn(
          `Failed to enqueue listing optimization for SKU ${sku}: ${err}`,
        );
      }
    };

    // Do not identify a part from its MPN alone during intake. Marketplace
    // matches can be wrong; wait for saved photos before creating product
    // identity fields or queuing optimization.
    const savedImageCount = (listing.itemPhotoUrl ?? '')
      .split('|')
      .map((url) => url.trim())
      .filter(Boolean).length;
    if (
      listing.title === placeholderTitle &&
      savedImageCount >= PART_LOOKUP_MIN_VISION_IMAGES
    ) {
      void this.autoEnrichListing(listing, dto).then((identified) =>
        identified ? enqueueOptimization() : undefined,
      );
    } else if (listing.title !== placeholderTitle) {
      // Preserve explicitly supplied titles; only those may proceed without
      // photo identification.
      await enqueueOptimization();
    }

    return { listing };
  }

  /**
   * Auto-enrich a newly created intake listing only after at least two photos
   * are saved. MPN-only seller matches can be incorrect and are not enough
   * evidence to assign a product title.
   */
  private async autoEnrichListing(
    listing: ListingRecord,
    dto: CreateIntakePartDto,
  ): Promise<boolean> {
    try {
      const partNumber = this.sanitizePartNumber(dto.partNumber);
      if (!partNumber) return false;

      const imageUrls = (listing.itemPhotoUrl ?? '')
        .split('|')
        .map((url) => url.trim())
        .filter(Boolean);
      if (imageUrls.length < PART_LOOKUP_MIN_VISION_IMAGES) return false;

      const finalized = await this.lookupPart({
        partNumber,
        brand: dto.brand,
        vehicleMake: dto.vehicleMake,
        partType: dto.partType,
        imageUrls,
      });

      // Step 4: Apply results, respecting user overrides
      const placeholderTitle = this.stripTitleSpecialChars(
        `${dto.brand} ${partNumber}`,
      ).slice(0, 80);
      let titleChanged = false;

      // Title: only overwrite if still placeholder
      if (listing.title === placeholderTitle && finalized.partName?.trim()) {
        listing.title = this.buildSeoTitle(
          finalized.brand ?? dto.brand,
          finalized.partName,
          partNumber,
        );
        titleChanged = true;
      }

      // Brand: only if user didn't provide one
      if (!dto.brand?.trim() && finalized.brand?.trim()) {
        listing.cBrand = finalized.brand.trim();
      }

      // Model: only if empty
      if (!listing.extractedModel && finalized.model?.trim()) {
        listing.extractedModel = finalized.model.trim();
      }

      // Category: only if empty
      if (!listing.categoryName && finalized.category?.trim()) {
        listing.categoryName = finalized.category.trim();
      }

      // cType starts as the part-source dropdown value. Visual identification
      // can replace a stale descriptive type left by an earlier lookup.
      const existingCType = (listing.cType ?? '').trim().toLowerCase();
      const fillerCTypes = new Set([
        'oem',
        'aftermarket',
        'salvage',
        'used',
        'new',
        'general',
        'unknown',
        'other',
      ]);
      if (
        finalized.partName?.trim() &&
        (finalized.source === 'vision' ||
          !listing.cType?.trim() ||
          fillerCTypes.has(existingCType))
      ) {
        listing.cType = this.stripTitleSpecialChars(finalized.partName).slice(
          0,
          80,
        );
      }

      // Description: merge user notes + AI note
      if (finalized.note?.trim()) {
        const userNotes = dto.description?.trim();
        listing.description =
          [userNotes, finalized.note.trim()].filter(Boolean).join('\n\n') ||
          null;
      }

      // OEM part number: update if AI found a better one
      if (finalized.partNumber?.trim()) {
        const cleanedPn = this.sanitizePartNumber(finalized.partNumber);
        listing.cOeOemPartNumber = cleanedPn;
        listing.cManufacturerPartNumber = cleanedPn;
      }

      // Step 5: Save listing
      await this.listingRepo.save(listing);

      // Step 6: Update catalog product
      if (listing.customLabelSku) {
        try {
          const product = await this.catalogProductRepo.findOneBy({
            sku: listing.customLabelSku,
          });
          if (product) {
            if (titleChanged && listing.title) product.title = listing.title;
            if (listing.cBrand) product.brand = listing.cBrand;
            if (listing.cType) product.partType = listing.cType;
            if (listing.categoryName)
              product.categoryName = listing.categoryName;
            if (listing.description) product.description = listing.description;
            await this.catalogProductRepo.save(product);
          }
        } catch (err) {
          this.logger.warn(
            `Auto-enrich: failed to update catalog product ${listing.customLabelSku}: ${err}`,
          );
        }
      }

      this.logger.log(
        `Auto-enriched ${listing.customLabelSku}: "${listing.title}" (${finalized.confidence})`,
      );
      return true;
    } catch (err) {
      this.logger.warn(
        `Auto-enrichment failed for ${listing.customLabelSku ?? dto.partNumber}: ${err}`,
      );
      return false;
    }
  }

  /**
   * Build an eBay-compliant SEO title (≤80 chars).
   * Format: [Make] [Part Name] [OEM Part Number] OEM Used
   */
  private buildSeoTitle(
    make: string | null | undefined,
    partName: string | null | undefined,
    oemNumber: string | null | undefined,
  ): string {
    const cleanedOem = this.sanitizePartNumber(oemNumber);
    const parts = [
      make?.trim(),
      partName?.trim(),
      cleanedOem,
      'OEM Used',
    ].filter(Boolean);
    let title = parts.join(' ');
    if (title.length > 80) {
      // Try without "OEM Used" suffix first
      const withoutSuffix = [make?.trim(), partName?.trim(), cleanedOem]
        .filter(Boolean)
        .join(' ');
      title =
        withoutSuffix.length <= 80
          ? withoutSuffix
          : withoutSuffix.slice(0, 77) + '...';
    }
    return this.stripTitleSpecialChars(
      title || `${make ?? ''} ${cleanedOem}`.trim(),
    ).slice(0, 80);
  }

  async lookupAndApplyToListing(
    listingId: string,
  ): Promise<{ listing: ListingRecord; lookup: PartLookupResult }> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing || listing.deletedAt) {
      throw new NotFoundException(`Listing ${listingId} not found`);
    }

    const partNumber = this.sanitizePartNumber(
      listing.cOeOemPartNumber || listing.cManufacturerPartNumber,
    );
    if (!partNumber) {
      throw new BadRequestException('Listing has no OEM/part number');
    }

    const imageUrls = (listing.itemPhotoUrl ?? '')
      .split('|')
      .map((u) => u.trim())
      .filter(Boolean);
    if (
      listing.origin === ListingOrigin.ADD_PART &&
      imageUrls.length < PART_LOOKUP_MIN_VISION_IMAGES
    ) {
      throw new BadRequestException(
        'Upload at least two clear part photos before identifying an Add Part listing.',
      );
    }

    // Keep the operator-entered vehicle make separate from the listing's
    // brand so Browse results can be checked against the intended vehicle.
    const lookup = await this.lookupPart({
      partNumber,
      brand: listing.cBrand?.trim() || undefined,
      vehicleMake: listing.extractedMake?.trim() || undefined,
      imageUrls,
      // cType may be the incorrect identity from an earlier enrichment. Do
      // not let it select a specialised prompt before the photos identify the
      // actual part.
    });

    if (lookup.partName?.trim()) {
      listing.title = this.stripTitleSpecialChars(lookup.partName).slice(0, 80);
      // Prefer a real part name over intake filler ("OEM"/"Salvage"/etc.)
      // so the deterministic title composer has something usable in cType.
      const existingType = (listing.cType ?? '').trim().toLowerCase();
      const fillerTypes = new Set([
        'oem',
        'aftermarket',
        'salvage',
        'used',
        'new',
        'general',
        'unknown',
        'other',
      ]);
      if (
        lookup.source === 'vision' ||
        !listing.cType?.trim() ||
        fillerTypes.has(existingType)
      ) {
        listing.cType = this.stripTitleSpecialChars(lookup.partName).slice(
          0,
          80,
        );
      }
    }
    if (lookup.brand?.trim()) {
      listing.cBrand = lookup.brand.trim();
    }
    if (lookup.make?.trim()) {
      listing.extractedMake = lookup.make.trim();
    } else if (lookup.brand?.trim() && !listing.extractedMake?.trim()) {
      listing.extractedMake = lookup.brand.trim();
    }
    if (lookup.model?.trim()) {
      listing.extractedModel = lookup.model.trim();
    }
    if (lookup.category?.trim()) {
      listing.categoryName = lookup.category.trim();
    }
    if (lookup.note?.trim()) {
      listing.description = lookup.note.trim();
    }
    if (lookup.partNumber?.trim()) {
      const cleanedPn = this.sanitizePartNumber(lookup.partNumber);
      listing.cOeOemPartNumber = cleanedPn;
      listing.cManufacturerPartNumber = cleanedPn;
    }

    const saved = await this.listingRepo.save(listing);
    await this.syncLookupFieldsToCatalogProduct(saved);

    // Seed catalog fitment with the Browse-reported year/make/model so the
    // later MVL expansion and deterministic title have a real year to work
    // with — without this, titles publish as "Volkswagen Rear Exterior…"
    // with no year when MVL finds nothing for a sparse seed.
    if (
      saved.customLabelSku &&
      lookup.year &&
      (lookup.make || lookup.brand) &&
      lookup.model
    ) {
      await this.seedCatalogFitmentFromBrowse(saved.customLabelSku, {
        year: lookup.year,
        make: (lookup.make || lookup.brand)!,
        model: lookup.model,
      });
    }

    return { listing: saved, lookup };
  }

  private async syncLookupFieldsToCatalogProduct(
    listing: ListingRecord,
  ): Promise<void> {
    const sku = listing.customLabelSku?.trim();
    if (!sku) return;

    try {
      const product = await this.catalogProductRepo.findOne({
        where: { sku },
      });
      if (!product) return;

      if (listing.title?.trim()) {
        product.title = listing.title.trim();
        product.titleNormalized = listing.title
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, '')
          .replace(/\s+/g, ' ')
          .trim();
      }
      if (listing.description?.trim())
        product.description = listing.description.trim();
      if (listing.cBrand?.trim()) {
        product.brand = listing.cBrand.trim();
        product.brandNormalized = listing.cBrand.toLowerCase().trim();
      }
      if (listing.categoryName?.trim())
        product.categoryName = listing.categoryName.trim();
      if (listing.cManufacturerPartNumber?.trim()) {
        const partNumber = this.sanitizePartNumber(
          listing.cManufacturerPartNumber,
        );
        product.mpn = partNumber;
        product.mpnNormalized = partNumber
          .toLowerCase()
          .replace(/[\s\-]/g, '');
        product.oemPartNumber = partNumber;
      }

      await this.catalogProductRepo.save(product);
    } catch (err) {
      this.logger.warn(
        `Failed to sync photo-identified fields to CatalogProduct SKU ${sku}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private async seedCatalogFitmentFromBrowse(
    sku: string,
    vehicle: { year: string; make: string; model: string },
  ): Promise<void> {
    try {
      const product = await this.catalogProductRepo.findOne({ where: { sku } });
      if (!product) return;
      const existing = Array.isArray(product.fitmentData)
        ? product.fitmentData
        : [];
      const hasYear = existing.some((r) => {
        const y = String(r.Year ?? r.year ?? '');
        return /^(19|20)\d{2}/.test(y);
      });
      if (hasYear) return;
      const seed = {
        Year: vehicle.year,
        Make: vehicle.make,
        Model: vehicle.model,
        Source: 'ebay_browse',
      };
      await this.catalogProductRepo.update(product.id, {
        fitmentData: [seed, ...existing],
      } as any);
      this.logger.log(
        `Seeded Browse fitment for SKU ${sku}: ${vehicle.year} ${vehicle.make} ${vehicle.model}`,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to seed Browse fitment for SKU ${sku}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  async listBrands(query?: string): Promise<{ brands: string[] }> {
    const catalogRows = await this.listingRepo
      .createQueryBuilder('r')
      .select('DISTINCT r."cBrand"', 'brand')
      .where(`r."cBrand" IS NOT NULL AND TRIM(r."cBrand") != ''`)
      .andWhere(`r."deletedAt" IS NULL`)
      .orderBy('r."cBrand"', 'ASC')
      .getRawMany<{ brand: string }>();

    const catalogBrands = catalogRows
      .map((row) => row.brand?.trim())
      .filter((b): b is string => Boolean(b));

    const merged = new Set<string>([
      ...AUTOMOTIVE_OEM_BRANDS,
      ...catalogBrands,
    ]);
    let brands = [...merged].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' }),
    );

    const q = query?.trim();
    if (q) {
      const lower = q.toLowerCase();
      brands = brands.filter((b) => b.toLowerCase().includes(lower));
    }

    return { brands };
  }

  async lookupPart(dto: PartLookupDto): Promise<PartLookupResult> {
    const partNumber = this.sanitizePartNumber(dto.partNumber);
    if (!partNumber) {
      throw new BadRequestException('partNumber is required');
    }

    const imageUrls = (dto.imageUrls ?? [])
      .map((u) => u.trim())
      .filter(Boolean);

    // Prefer the actual uploaded part photos when they are available. Seller
    // MPN fields can be wrong, so an exact eBay search result must not overrule
    // a usable visual identification.
    let visionAttempt:
      | {
          result: Partial<PartLookupResult>;
          costUsd: number;
          visionModel: string;
        }
      | undefined;
    if (imageUrls.length >= PART_LOOKUP_MIN_VISION_IMAGES) {
      try {
        visionAttempt = await this.runVisionLookup(
          partNumber,
          imageUrls,
          dto.brand,
          dto.partType,
          dto.vehicleMake,
        );
      } catch (err) {
        this.logger.warn(
          `Photo part lookup failed for ${partNumber}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    if (
      visionAttempt &&
      this.isVisionLookupUsable(visionAttempt.result, partNumber)
    ) {
      return {
        ...(await this.finalizeLookupFields(
          visionAttempt.result,
          partNumber,
          true,
        )),
        source: 'vision',
        aiModel: visionAttempt.visionModel,
        visionModel: visionAttempt.visionModel,
        estimatedCostUsd: visionAttempt.costUsd,
        fallbackUsed: true,
      };
    }

    // With photos, a conflicting or inconclusive visual result must not
    // silently fall back to seller listings selected only by the entered MPN.
    if (imageUrls.length >= PART_LOOKUP_MIN_VISION_IMAGES) {
      throw new BadRequestException(
        'The photos did not confirm this part number. Check the label and overall photos, then review the part manually before retrying.',
      );
    }

    const browseAttempt = await this.runBrowseLookup(
      partNumber,
      dto.brand,
      dto.vehicleMake,
    );
    if (browseAttempt && this.isOemLookupUsable(browseAttempt.result)) {
      return {
        ...(await this.finalizeLookupFields(
          browseAttempt.result,
          partNumber,
          true,
        )),
        source: 'ebay_browse',
        aiModel: 'ebay-browse-api',
        estimatedCostUsd: 0,
        fallbackUsed: false,
      };
    }

    this.assertAiConfigured();

    // Text fallback is limited to photo-less calls. With photos, an
    // inconclusive or conflicting visual result above requires manual review.
    const oemModel =
      this.config.get<string>('OPENAI_MODEL_TEXT') ||
      this.config.get<string>('OPENAI_CHAT_MODEL', 'openai/gpt-4o-mini');

    const oemAttempt = await this.runOemTextLookup(partNumber, dto, oemModel);
    if (!this.isOemLookupUsable(oemAttempt.result)) {
      throw new BadRequestException(
        `Could not identify part ${partNumber}: no matching eBay listings found and the AI text lookup was inconclusive. Add photos (label close-up + overall shot) or verify the part number, then try again.`,
      );
    }

    const finalized = await this.finalizeLookupFields(
      oemAttempt.result,
      partNumber,
    );
    return {
      ...finalized,
      source: 'oem_text',
      aiModel: oemModel,
      estimatedCostUsd: oemAttempt.costUsd,
      fallbackUsed: true,
    };
  }

  private assertAiConfigured(): void {
    const apiKey = this.config.get<string>('OPENAI_API_KEY', '');
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'AI lookup is unavailable — OPENAI_API_KEY is not configured.',
      );
    }
  }

  private isOemLookupUsable(result: Partial<PartLookupResult>): boolean {
    if (result.confidence === 'low') return false;

    const partName = result.partName?.trim();
    const brand = result.brand?.trim();
    const category = result.category?.trim();
    const note = result.note?.trim();

    if (!partName) return false;
    if (!brand && !category && !note) return false;

    if (result.confidence === 'medium' && !brand && !category) return false;

    return true;
  }

  private isVisionLookupUsable(
    result: Partial<PartLookupResult>,
    expectedPartNumber: string,
  ): boolean {
    if (!result.partName?.trim() || result.confidence === 'low') return false;

    const returnedPartNumber = result.partNumber?.trim();
    if (!returnedPartNumber) return true;

    const normalizePartNumber = (value: string) =>
      this.sanitizePartNumber(value)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
    return (
      normalizePartNumber(returnedPartNumber) ===
      normalizePartNumber(expectedPartNumber)
    );
  }

  private browseItemMatchesVehicleMake(
    item: {
      title: string;
      brand: string | null;
      fitmentHints: Array<{ year?: string; make?: string; model?: string }>;
    },
    vehicleMakeHint?: string,
  ): boolean {
    if (!vehicleMakeHint?.trim()) return true;

    const expectedMake = normalizeVehicleMake(vehicleMakeHint);
    const itemText = normalizeVehicleMake(`${item.title} ${item.brand ?? ''}`);
    if (` ${itemText} `.includes(` ${expectedMake} `)) return true;

    const evidence = new Set<string>();
    for (const hint of item.fitmentHints ?? []) {
      // Ignore a lone Manufacturer aspect: it can be the part brand, not its
      // vehicle application.
      if (hint.make && (hint.year || hint.model)) {
        evidence.add(normalizeVehicleMake(hint.make));
      }
    }
    for (const make of extractVehicleMakeEvidence(
      `${item.title} ${item.brand ?? ''}`,
    )) {
      evidence.add(make);
    }

    // Missing vehicle evidence is inconclusive. Explicitly conflicting
    // evidence is enough to reject the seller listing as an identity source.
    return evidence.size === 0 || evidence.has(expectedMake);
  }

  /**
   * Identify a part from live eBay listings carrying the same OEM/MPN via
   * the Browse API. Only explicit MPN matches without conflicting vehicle
   * make evidence may supply the title. Returns null when eBay has no safe
   * match or the API call fails; callers fall back to vision / AI text lookup.
   */
  private async runBrowseLookup(
    partNumber: string,
    brandHint?: string,
    vehicleMakeHint?: string,
  ): Promise<{ result: Partial<PartLookupResult> } | null> {
    try {
      let lookup = await this.browseApi.searchByMpn(
        brandHint ?? '',
        partNumber,
        { limit: 10 },
      );
      // Brand hints can be mistyped/noisy — retry with the bare part number
      // so a wrong brand doesn't block identification.
      if ((!lookup.found || lookup.items.length === 0) && brandHint?.trim()) {
        lookup = await this.browseApi.searchByMpn('', partNumber, {
          limit: 10,
        });
      }
      if (!lookup.found || lookup.items.length === 0) return null;

      const normalize = (v: string | null | undefined) =>
        (v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const target = normalize(partNumber);

      const detailed = lookup.items.filter(
        (i) => i.title && (Object.keys(i.aspects).length > 0 || i.brand),
      );
      const exactMpn = detailed.filter(
        (i) =>
          normalize(i.mpn) === target ||
          Object.values(i.aspects).some((vals) =>
            vals.some((v) => normalize(v) === target),
          ),
      );
      // Search text alone is not proof that a seller listing represents this
      // part number. Never infer the product title from a non-exact result.
      if (exactMpn.length === 0) return null;

      const pool = exactMpn.filter((item) =>
        this.browseItemMatchesVehicleMake(item, vehicleMakeHint),
      );
      if (pool.length === 0) {
        this.logger.warn(
          `Browse part lookup rejected ${partNumber}: eBay results conflict with vehicle make "${vehicleMakeHint}"`,
        );
        return null;
      }
      const best =
        pool.find((i) => i.epid && i.categoryId) ??
        pool.find((i) => i.categoryId) ??
        pool[0];
      if (!best) return null;

      const partName =
        this.str(best.aspects['Type']?.[0]) ??
        this.derivePartNameFromTitle(
          best.title,
          partNumber,
          brandHint ?? best.brand ?? undefined,
        );
      if (!partName) return null;

      const brand =
        this.str(best.brand) ??
        this.str(best.aspects['Brand']?.[0]) ??
        this.str(brandHint);
      // Prefer a fitment hint that has year+make+model so the title gets a
      // real year range even when MVL expansion later finds nothing.
      const bestHint =
        (best.fitmentHints ?? []).find((h) => h.year && h.make && h.model) ??
        (best.fitmentHints ?? []).find((h) => h.make && h.model) ??
        (best.fitmentHints ?? [])[0];
      const model = this.str(bestHint?.model);
      const make = this.str(bestHint?.make) ?? this.str(brand);
      const yearRaw = this.str(bestHint?.year);
      const yearMatch = yearRaw?.match(/(19|20)\d{2}/);
      const year = yearMatch ? yearMatch[0] : undefined;
      const category = this.str(best.categoryName);

      const fitmentSummary = (best.fitmentHints ?? [])
        .slice(0, 4)
        .map((h) => [h.year, h.make, h.model].filter(Boolean).join(' '))
        .filter(Boolean)
        .join('; ');
      const noteParts = [
        `Identified from live eBay listings matching OEM/MPN ${partNumber}.`,
        best.epid ? `eBay catalog EPID ${best.epid}.` : '',
        fitmentSummary ? `Reported fitment: ${fitmentSummary}.` : '',
        'Used OEM part — verify the part number against your vehicle before purchase.',
      ].filter(Boolean);

      this.logger.log(
        `Browse part lookup identified ${partNumber}: "${partName}" ` +
          `(category="${category ?? ''}", year=${year ?? ''}, make=${make ?? ''}, ` +
          `model=${model ?? ''}, exactMpnMatch=${exactMpn.length > 0})`,
      );

      return {
        result: {
          partName,
          brand,
          make,
          model,
          year,
          category,
          note: noteParts.join(' '),
          partNumber: best.mpn ? this.sanitizePartNumber(best.mpn) : partNumber,
          confidence: exactMpn.length > 0 ? 'high' : 'medium',
        },
      };
    } catch (err) {
      this.logger.warn(
        `Browse part lookup failed for ${partNumber}: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }
  }

  /**
   * Derive a listing-ready part name from another seller's title by
   * stripping the part number, brand tokens, year ranges, and condition
   * boilerplate.
   */
  private derivePartNameFromTitle(
    title: string | null | undefined,
    partNumber: string,
    brand?: string | null,
  ): string | undefined {
    return derivePartNameFromTitle(title, partNumber, brand);
  }

  private async runOemTextLookup(
    partNumber: string,
    dto: PartLookupDto,
    chatModel: string,
  ): Promise<{ result: Partial<PartLookupResult>; costUsd: number }> {
    const contextLines = [`Part number / OEM: ${partNumber}`];
    if (dto.brand?.trim())
      contextLines.push(`Known brand hint: ${dto.brand.trim()}`);
    if (dto.vehicleMake?.trim())
      contextLines.push(`Target vehicle make: ${dto.vehicleMake.trim()}`);
    if (dto.vin?.trim())
      contextLines.push(`Donor VIN (if relevant): ${dto.vin.trim()}`);

    const response = await this.openAi.chat({
      model: chatModel,
      systemPrompt: PART_LOOKUP_SYSTEM_PROMPT,
      userPrompt: contextLines.join('\n'),
      listingText: true,
      jsonMode: true,
      maxTokens: 800,
      temperature: 0.2,
      costLane: 'single-listing-part-lookup',
    });

    const parsed = sanitizeJson(
      typeof response.content === 'string'
        ? response.content
        : JSON.stringify(response.content ?? response.rawContent),
    ) as PartLookupResult;

    return {
      result: {
        partName: this.str(parsed.partName),
        brand: this.str(parsed.brand),
        model: this.str(parsed.model),
        category: this.str(parsed.category),
        note: this.str(parsed.note),
        confidence: this.normalizeConfidence(parsed.confidence),
      },
      costUsd: response.estimatedCostUsd,
    };
  }

  /**
   * Download, downscale, and re-encode images as base64 data URIs so the
   * vision provider (which fetches image URLs server-side) never sees the
   * original oversized file. Skips images that fail to download/decode
   * rather than failing the whole batch — the caller falls back to the
   * original error if every image is unusable.
   */
  private async resizeImagesForVision(imageUrls: string[]): Promise<string[]> {
    const optimized = await Promise.all(
      imageUrls.map(async (url) => {
        if (url.startsWith('data:')) {
          const match = url.match(/^data:image\/[^;]+;base64,(.+)$/s);
          if (!match?.[1]) return null;
          try {
            const buffer = Buffer.from(match[1], 'base64');
            const resized = await sharp(buffer)
              .rotate()
              .resize({
                width: 1600,
                height: 1600,
                fit: 'inside',
                withoutEnlargement: true,
              })
              .jpeg({ quality: 80, mozjpeg: true })
              .toBuffer();
            return `data:image/jpeg;base64,${resized.toString('base64')}`;
          } catch {
            return null;
          }
        }

        return this.imageOptimizer
          .downloadAndOptimize(url, {
            targetFormat: 'jpg',
            maxWidth: 1600,
            quality: 80,
          })
          .catch(() => null);
      }),
    );

    const dataUrls: string[] = [];
    for (const img of optimized) {
      if (!img) continue;
      if (typeof img === 'string') {
        dataUrls.push(img);
        continue;
      }
      try {
        const buffer = fs.readFileSync(img.localPath);
        const mime = img.format === 'webp' ? 'image/webp' : 'image/jpeg';
        dataUrls.push(`data:${mime};base64,${buffer.toString('base64')}`);
      } catch (err) {
        this.logger.debug(
          `Could not read optimized image for vision retry: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    return dataUrls;
  }

  /**
   * App-managed S3 objects are private. Read them with the app's S3 identity
   * and send bounded image data to vision so the provider does not have to
   * fetch the private bucket URL. External image URLs stay intact.
   */
  private async prepareVisionImageInputs(
    imageUrls: string[],
  ): Promise<string[]> {
    return Promise.all(
      imageUrls.map(async (url) => {
        const key = this.storageService.keyFromUrl(url);
        if (!key) return url;

        try {
          let buffer = await this.storageService.getObjectBuffer(key);
          let mime = this.visionMimeType(key);
          const metadata = await sharp(buffer).metadata().catch(() => null);
          if (
            buffer.length > 8 * 1024 * 1024 ||
            (metadata?.width ?? 0) > 2000 ||
            (metadata?.height ?? 0) > 2000
          ) {
            try {
              const resized = await sharp(buffer)
                .rotate()
                .resize({
                  width: 1600,
                  height: 1600,
                  fit: 'inside',
                  withoutEnlargement: true,
                })
                .jpeg({ quality: 82, mozjpeg: true })
                .toBuffer();
              if (resized.length < buffer.length) {
                buffer = resized;
                mime = 'image/jpeg';
              }
            } catch {
              // Preserve the original bytes if the format cannot be resized.
            }
          }
          return `data:${mime};base64,${buffer.toString('base64')}`;
        } catch (err) {
          this.logger.warn(
            `Could not read an app-managed listing photo for vision: ${err instanceof Error ? err.message : err}`,
          );
          throw err;
        }
      }),
    );
  }

  private visionMimeType(key: string): string {
    const extension = key.split('.').pop()?.toLowerCase();
    const mimeByExtension: Record<string, string> = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
      gif: 'image/gif',
      heic: 'image/heic',
      heif: 'image/heif',
      avif: 'image/avif',
    };
    return (extension && mimeByExtension[extension]) || 'image/jpeg';
  }

  private async runVisionLookup(
    partNumberHint: string,
    imageUrls: string[],
    brandHint?: string,
    partType?: string,
    vehicleMakeHint?: string,
  ): Promise<{
    result: Partial<PartLookupResult>;
    costUsd: number;
    visionModel: string;
  }> {
    const brandLine = brandHint?.trim()
      ? `Brand / OEM manufacturer hint: ${brandHint.trim()}`
      : 'Brand hint: not provided — infer from labels when visible';

    // Use the specialised ECU prompt for electronic modules (ECU, TCM, BCM, etc.)
    // which extracts part numbers and visible label text instead of guessing vehicle identity.
    const useEcuPrompt = isEcuPartType(partType);

    let prompt: string;
    if (useEcuPrompt) {
      prompt = ECU_IDENTIFICATION_PROMPT;
      this.logger.log(
        `Using ECU identification prompt for partType="${partType}"`,
      );
    } else {
      prompt = SINGLE_LISTING_VISION_PROMPT.replace(
        '{partNumberHint}',
        partNumberHint,
      )
        .replace('{brandHint}', brandLine)
        .replace(
          '{vehicleMakeHint}',
          vehicleMakeHint?.trim() || 'not provided',
        );
    }
    const visionContext = {
      partNumber: partNumberHint,
      donorMake: vehicleMakeHint?.trim() || brandHint,
      partType: useEcuPrompt ? (partType ?? 'ecu') : 'single_listing_form',
    };
    const visionImageUrls = await this.prepareVisionImageInputs(imageUrls);
    let visionResult: VisionEnrichmentResult;
    try {
      visionResult = await this.visionPipeline.analyze(
        visionImageUrls,
        visionContext,
        prompt,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The vision provider fetches image URLs server-side and rejects
      // anything over its own size cap (seen as "cannot exceed 30MB").
      // Retrying the same oversized URL blindly can never succeed — resize
      // once locally and retry with a downsized copy instead of burning
      // repeated retries on a deterministically-doomed call.
      if (!/cannot exceed/i.test(message)) throw err;

      this.logger.warn(
        `Vision call failed on oversized image(s), resizing and retrying once: ${message}`,
      );
      const resizedUrls = await this.resizeImagesForVision(visionImageUrls);
      if (resizedUrls.length === 0) throw err;

      visionResult = await this.visionPipeline.analyze(
        resizedUrls,
        visionContext,
        prompt,
      );
    }

    const parsed = visionResult.raw;

    // For ECU prompts, the output schema is different (partNumbers, visibleText, vehicleApplication)
    if (useEcuPrompt && visionResult.ecuIdentifiers) {
      const ecu = visionResult.ecuIdentifiers;
      const visibleText = ecu.visibleText ?? [];
      if (!this.visibleTextContainsPartNumber(visibleText, partNumberHint)) {
        throw new BadRequestException(
          'Photo label text does not confirm the supplied part number. Check the label and review manually before retrying.',
        );
      }
      const bestPartNumber =
        ecu.mpn || ecu.oemNumber || ecu.hardwareNumber || partNumberHint;
      let note = '';
      if (ecu.hardwareNumber) note += `HW: ${ecu.hardwareNumber}. `;
      if (ecu.softwareNumber) note += `SW: ${ecu.softwareNumber}. `;
      if (ecu.otherNumbers?.length)
        note += `Other: ${ecu.otherNumbers.join(', ')}. `;
      if (visibleText.length > 0) {
        note += `Visible text: ${visibleText.slice(0, 8).join('; ')}`;
      }

      return {
        result: {
          partName: ecu.partType
            ? `${ecu.brand ?? ''} ${ecu.partType} ${bestPartNumber}`.trim()
            : undefined,
          brand: ecu.brand ?? undefined,
          model: ecu.vehicleModel ?? undefined,
          category: ecu.partType ?? 'Engine Control Units (ECUs)',
          note: note.trim() || undefined,
          partNumber: bestPartNumber,
          confidence: this.normalizeConfidence(ecu.confidence?.overall),
        },
        costUsd: visionResult.estimatedCostUsd,
        visionModel: visionResult.model,
      };
    }

    // Standard (non-ECU) result extraction
    const coverage = parsed.imageCoverage as
      | Record<string, unknown>
      | undefined;
    const hasLabelShot = coverage?.hasLabelShot === true;
    const hasOverallShot = coverage?.hasOverallShot === true;
    const coverageIncomplete = !hasLabelShot || !hasOverallShot;

    // Incomplete photo coverage lowers confidence but can still identify the
    // part when the model produced a usable name.
    if (
      coverageIncomplete &&
      !this.str(parsed.partName) &&
      !this.str(parsed.title)
    ) {
      throw new BadRequestException(
        'Photos must include both a label/part-number close-up and an overall part shot. Add the missing photo type and try again.',
      );
    }
    if (coverageIncomplete) {
      this.logger.warn(
        `Vision lookup: incomplete photo coverage (label=${hasLabelShot}, overall=${hasOverallShot}) — using result at reduced confidence`,
      );
    }

    const visibleText = Array.isArray(parsed.visibleText)
      ? parsed.visibleText.map(String).filter(Boolean)
      : [];
    if (!this.visibleTextContainsPartNumber(visibleText, partNumberHint)) {
      throw new BadRequestException(
        'Photo label text does not confirm the supplied part number. Check the label and review manually before retrying.',
      );
    }
    let note = this.str(parsed.note);
    if (visibleText.length > 0) {
      const ocrSnippet = visibleText.slice(0, 8).join('; ');
      note = note
        ? `${note} Visible text: ${ocrSnippet}`
        : `Visible text: ${ocrSnippet}`;
    }

    const fitment = parsed.fitment as Record<string, unknown> | undefined;
    const confidenceRaw = parsed.confidence;
    const confidenceLevel =
      typeof confidenceRaw === 'object' && confidenceRaw !== null
        ? ((confidenceRaw as Record<string, unknown>).overall ?? confidenceRaw)
        : confidenceRaw;

    return {
      result: {
        partName: this.str(parsed.partName) ?? this.str(parsed.title),
        brand: this.str(parsed.brand),
        model: this.str(parsed.model) ?? this.str(fitment?.model),
        category: this.str(parsed.category) ?? this.str(parsed.partType),
        note,
        partNumber: this.str(
          this.sanitizePartNumber(
            this.str(parsed.partNumber) ??
              this.str(parsed.mpn) ??
              this.str(parsed.oemNumber),
          ),
        ),
        confidence:
          coverageIncomplete &&
          this.normalizeConfidence(confidenceLevel) === 'high'
            ? 'medium'
            : this.normalizeConfidence(confidenceLevel),
      },
      costUsd: visionResult.estimatedCostUsd,
      visionModel: visionResult.model,
    };
  }

  private async finalizeLookupFields(
    partial: Partial<PartLookupResult>,
    fallbackPartNumber: string,
    replacePartNumber = false,
  ): Promise<
    Omit<
      PartLookupResult,
      'source' | 'aiModel' | 'estimatedCostUsd' | 'fallbackUsed' | 'visionModel'
    >
  > {
    let brand = partial.brand;
    let model = partial.model;
    let mvlMatched = false;

    if (brand) {
      const canonical = await this.mvl.resolveCanonicalMakeModel(
        EbayMvlService.MOTORS_PARTS_CATEGORY,
        brand,
        model,
      );
      if (canonical.make) brand = canonical.make;
      if (canonical.model) model = canonical.model;
      mvlMatched = canonical.mvlMatched;
    }

    return {
      partName: partial.partName,
      brand,
      model,
      category: partial.category,
      note: partial.note,
      partNumber:
        replacePartNumber && partial.partNumber
          ? partial.partNumber
          : fallbackPartNumber,
      confidence: partial.confidence ?? 'medium',
      mvlMatched,
    };
  }

  private visibleTextContainsPartNumber(
    visibleText: string[],
    partNumber: string,
  ): boolean {
    const expected = this.sanitizePartNumber(partNumber)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (!expected) return false;

    return visibleText.some((text) => {
      const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
      for (let start = 0; start < tokens.length; start++) {
        let joined = '';
        for (let end = start; end < tokens.length; end++) {
          joined += tokens[end];
          if (joined === expected) return true;
          if (joined.length >= expected.length) break;
        }
      }
      return false;
    });
  }

  async allocateSku(): Promise<string> {
    const rows = await this.listingRepo.query<{ nextval: string }[]>(
      `SELECT nextval('sku_seq') AS nextval`,
    );
    const nextNum = Number(rows[0]?.nextval);
    return this.formatSku(nextNum);
  }

  /** Next row index for warehouse-intake parts (uq_listing_source_row requires unique triple). */
  private async allocateIntakeSourceRow(): Promise<number> {
    const rows = await this.listingRepo.query<{ nextval: string }[]>(
      `SELECT nextval('warehouse_intake_row_seq') AS nextval`,
    );
    return Number(rows[0]?.nextval);
  }

  private isUniqueViolation(err: unknown): boolean {
    return (
      err instanceof QueryFailedError &&
      (err as QueryFailedError & { driverError?: { code?: string } })
        .driverError?.code === '23505'
    );
  }

  private isSkuUniqueViolation(err: unknown): boolean {
    if (!this.isUniqueViolation(err)) return false;
    const driverError = (
      err as QueryFailedError & {
        driverError?: { constraint?: string };
      }
    ).driverError;
    return (
      driverError?.constraint === 'idx_listing_sku_marketplace_unique_active' ||
      driverError?.constraint === 'idx_listing_sku_unique_active' ||
      driverError?.constraint === 'uq_listing_sku_ci_active'
    );
  }

  private formatSku(num: number): string {
    return `${SKU_PREFIX}-${String(num).padStart(5, '0')}`;
  }

  private str(value: unknown): string | undefined {
    if (value == null) return undefined;
    const s = String(value).trim();
    return s || undefined;
  }

  /** Strip embedded whitespace from a part/OEM number — user-typed and
   * AI-vision-read values sometimes carry spaces (e.g. "5C5 881 106") that
   * eBay File Exchange and search treat as a single token. */
  private sanitizePartNumber(value: string | null | undefined): string {
    return (value ?? '').trim().replace(/\s+/g, '');
  }

  /** Strip characters outside the allowlist used across every title builder
   * in this codebase (letters/digits/spaces/-/&./,+). */
  private stripTitleSpecialChars(value: string | null | undefined): string {
    return (value ?? '')
      .replace(/[^A-Za-z0-9\s\-/&.,+]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private normalizeConfidence(value: unknown): PartLookupResult['confidence'] {
    const v = String(value ?? '').toLowerCase();
    if (v === 'high' || v === 'medium' || v === 'low') return v;
    return 'medium';
  }
}
