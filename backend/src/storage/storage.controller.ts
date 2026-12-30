import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { pipeline, type Readable } from 'stream';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Queue } from 'bullmq';
import { IsNull, Not, Repository } from 'typeorm';
import { SkipThrottle } from '@nestjs/throttler';
import { ImageAsset } from './entities/image-asset.entity.js';
import { StorageService } from './storage.service.js';
import { ImageProcessorService } from './image-processor.service.js';
import {
  BulkRequestUploadDto,
  RequestUploadDto,
} from './dto/request-upload.dto.js';
import { UpdateAssetDto } from './dto/image-transform.dto.js';
import type {
  CatalogVariantJobData,
  ThumbnailJobData,
} from './processors/thumbnail.processor.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { ListingRecord } from '../listings/listing-record.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';

@ApiTags('Storage')
@Controller('storage')
@RequirePermissions('storage.view')
export class StorageController {
  private readonly logger = new Logger(StorageController.name);

  /** Variant suffix pattern: e.g. .../hash_thumb.webp */
  private static readonly VARIANT_RE = /_(thumb|sm|medium|lg)\.webp$/;
  /** Original extensions to probe when locating the source of a variant. */
  private static readonly ORIGINAL_EXTS = [
    '.webp',
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.bmp',
    '.heic',
    '.avif',
  ];
  /** Original image extensions used when an optional WebP source is absent. */
  private static readonly WEBP_FALLBACK_EXTS = [
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.bmp',
    '.heic',
    '.avif',
  ];
  /** Max concurrent on-demand sharp renders (protects CPU on t3.medium). */
  private static readonly MAX_VARIANT_GEN = 4;
  /** Renders allowed to wait for a slot; beyond this, 503 at once. */
  private static readonly MAX_VARIANT_WAITING = 60;
  /** Lets the page's other pictures finish before the remaining sizes start. */
  private static readonly REMAINING_VARIANTS_DELAY_MS = 15_000;
  /** Per-variant in-flight dedup: collapses concurrent requests for one size. */
  private readonly variantGenInflight = new Map<
    string,
    Promise<Buffer | null>
  >();
  private activeVariantGen = 0;
  private readonly variantGenWaiting: Array<() => void> = [];
  /** Most public image requests open at once; beyond this, 503 at once. */
  private static readonly MAX_SERVE_IN_FLIGHT = 300;
  private serveInFlight = 0;
  private serveFailures = { count: 0, loggedAt: 0 };

  constructor(
    private readonly storageService: StorageService,
    private readonly imageProcessor: ImageProcessorService,
    @InjectRepository(ImageAsset)
    private readonly assetRepo: Repository<ImageAsset>,
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    @InjectRepository(CatalogProduct)
    private readonly catalogProductRepo: Repository<CatalogProduct>,
    @InjectQueue('storage-thumbnails')
    private readonly thumbnailQueue: Queue<
      ThumbnailJobData | CatalogVariantJobData
    >,
  ) {}

  /**
   * Generate a pre-signed S3 upload URL.
   */
  @Post('upload-url')
  @RequirePermissions('storage.upload')
  @ApiOperation({ summary: 'Get pre-signed S3 upload URL' })
  async getUploadUrl(@Body() dto: RequestUploadDto) {
    const { uploadUrl, s3Key, assetId } =
      await this.storageService.generateUploadUrl(
        dto.filename,
        dto.mimeType,
        dto.listingId,
      );

    // Pre-create the asset record (status: awaiting upload)
    const asset = this.assetRepo.create({
      id: assetId,
      listingId: dto.listingId ?? null,
      s3Bucket: this.storageService.getBucket(),
      s3Key,
      mimeType: dto.mimeType,
      fileSizeBytes: dto.fileSize ?? 0,
      originalFilename: dto.filename,
    });
    await this.assetRepo.save(asset);

    return { uploadUrl, s3Key, assetId };
  }

  /**
   * Confirm an upload completed and trigger thumbnail generation.
   */
  @Post('confirm')
  @RequirePermissions('storage.upload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm upload and trigger thumbnail processing' })
  async confirmUpload(@Body() body: { assetId: string; listingId?: string }) {
    const asset = await this.assetRepo.findOneBy({ id: body.assetId });
    if (!asset) {
      throw new NotFoundException(`Asset ${body.assetId} not found`);
    }

    // Move from temp to permanent if needed
    if (body.listingId && this.storageService.isTempKey(asset.s3Key)) {
      const newKey = await this.storageService.confirmUpload(
        asset.s3Key,
        body.listingId,
        asset.id,
      );
      asset.s3Key = newKey;
      asset.listingId = body.listingId;
    }

    asset.cdnUrl = this.storageService.getCdnUrl(asset.s3Key);
    await this.assetRepo.save(asset);

    // Queue thumbnail generation
    await this.thumbnailQueue.add(
      'generate',
      { assetId: asset.id, s3Key: asset.s3Key },
      {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
      },
    );

    return { asset };
  }

  /**
   * Get all images for a listing.
   */
  @Get('listing/:listingId')
  @ApiOperation({ summary: 'Get all images for a listing' })
  async getListingImages(@Param('listingId') listingId: string) {
    const images = await this.assetRepo.find({
      where: { listingId },
      order: { sortOrder: 'ASC', uploadedAt: 'ASC' },
    });
    return { images };
  }

  /**
   * Update image metadata (sort order, primary flag).
   */
  @Patch(':assetId')
  @RequirePermissions('storage.manage')
  @ApiOperation({ summary: 'Update image sort order or primary flag' })
  async updateAsset(
    @Param('assetId') assetId: string,
    @Body() dto: UpdateAssetDto,
  ) {
    const asset = await this.assetRepo.findOneBy({ id: assetId });
    if (!asset) {
      throw new NotFoundException(`Asset ${assetId} not found`);
    }

    // If setting as primary, unset all other primaries for same listing
    if (dto.isPrimary && asset.listingId) {
      await this.assetRepo.update(
        { listingId: asset.listingId, isPrimary: true, id: Not(assetId) },
        { isPrimary: false },
      );
    }

    Object.assign(asset, dto);
    await this.assetRepo.save(asset);
    return { asset };
  }

  /**
   * Soft-delete an image.
   */
  @Delete(':assetId')
  @RequirePermissions('storage.manage')
  @ApiOperation({ summary: 'Soft-delete an image' })
  async deleteAsset(@Param('assetId') assetId: string) {
    const asset = await this.assetRepo.findOneBy({ id: assetId });
    if (!asset) {
      throw new NotFoundException(`Asset ${assetId} not found`);
    }
    await this.assetRepo.softDelete(assetId);
    return { deleted: true };
  }

  /**
   * Generate multiple pre-signed upload URLs at once.
   */
  @Post('bulk-upload-urls')
  @RequirePermissions('storage.upload')
  @ApiOperation({ summary: 'Generate multiple pre-signed upload URLs' })
  async getBulkUploadUrls(@Body() body: BulkRequestUploadDto) {
    const results = await this.storageService.generateBulkUploadUrls(
      body.files,
      body.listingId,
    );

    // Pre-create asset records
    const assets = results.map((r) =>
      this.assetRepo.create({
        id: r.assetId,
        listingId: body.listingId ?? null,
        s3Bucket: this.storageService.getBucket(),
        s3Key: r.s3Key,
        mimeType:
          body.files.find((f) => r.s3Key.includes(f.filename.split('.')[0]))
            ?.mimeType ?? 'image/webp',
        fileSizeBytes: 0,
      }),
    );
    await this.assetRepo.save(assets);

    return { uploads: results };
  }

  /**
   * Backfill responsive variants for existing images.
   * Finds images missing s3_key_medium (pre-optimization) and re-queues
   * them for variant generation. Runs in batches to avoid queue flooding.
   *
   * POST /storage/backfill-variants?batchSize=50
   */
  @Post('backfill-variants')
  @RequirePermissions('storage.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Backfill responsive variants for existing images',
  })
  async backfillVariants(@Query('batchSize') batchSizeParam?: string) {
    const batchSize = Math.min(
      Math.max(parseInt(batchSizeParam ?? '50', 10) || 50, 1),
      500,
    );

    // Find active images missing the medium variant key
    const candidates = await this.assetRepo
      .createQueryBuilder('a')
      .where('a.deleted_at IS NULL')
      .andWhere('a.s3_key IS NOT NULL')
      .andWhere('a.s3_key_medium IS NULL')
      .andWhere('a.s3_key NOT LIKE :temp', { temp: '%temp/%' })
      .orderBy('a.uploaded_at', 'DESC')
      .limit(batchSize)
      .getMany();

    if (candidates.length === 0) {
      return {
        queued: 0,
        remaining: 0,
        message: 'All images already have responsive variants',
      };
    }

    let queued = 0;
    for (const asset of candidates) {
      try {
        await this.thumbnailQueue.add(
          'generate',
          { assetId: asset.id, s3Key: asset.s3Key },
          {
            attempts: 2,
            backoff: { type: 'exponential', delay: 5000 },
            // Deduplicate: skip if a job for this asset is already queued
            jobId: `backfill-${asset.id}`,
          },
        );
        queued++;
      } catch (err) {
        this.logger.warn(
          `Failed to queue backfill for asset ${asset.id}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    // Count remaining
    const remaining = await this.assetRepo
      .createQueryBuilder('a')
      .where('a.deleted_at IS NULL')
      .andWhere('a.s3_key IS NOT NULL')
      .andWhere('a.s3_key_medium IS NULL')
      .andWhere('a.s3_key NOT LIKE :temp', { temp: '%temp/%' })
      .getCount();

    this.logger.log(
      `Backfill: queued ${queued} images for reprocessing, ${remaining} remaining`,
    );

    return {
      queued,
      remaining,
      message:
        remaining > 0
          ? `${remaining} images still need processing. Call again to continue.`
          : 'All images queued for processing',
    };
  }

  /**
   * Backfill responsive variants for catalog-imported images. These have no
   * image_assets row (mirrorRemoteImages writes straight to S3), so unlike
   * backfill-variants above this walks catalog_products.image_urls directly
   * and marks each product done via images_variants_generated_at once its
   * images are queued. Idempotent/resumable — call repeatedly to page
   * through the backlog.
   *
   * POST /storage/backfill-catalog-variants?batchSize=50
   */
  @Post('backfill-catalog-variants')
  @RequirePermissions('storage.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Backfill responsive variants for catalog-imported images',
  })
  async backfillCatalogVariants(@Query('batchSize') batchSizeParam?: string) {
    const batchSize = Math.min(
      Math.max(parseInt(batchSizeParam ?? '50', 10) || 50, 1),
      500,
    );

    const candidates = await this.catalogProductRepo
      .createQueryBuilder('p')
      .where('p.images_variants_generated_at IS NULL')
      .andWhere('p.image_urls IS NOT NULL')
      .andWhere('array_length(p.image_urls, 1) > 0')
      .orderBy('p.createdAt', 'DESC')
      .limit(batchSize)
      .getMany();

    if (candidates.length === 0) {
      return {
        productsQueued: 0,
        imagesQueued: 0,
        remaining: 0,
        message: 'All catalog products already have responsive variants',
      };
    }

    let imagesQueued = 0;
    let productsQueued = 0;
    for (const product of candidates) {
      try {
        for (const url of product.imageUrls ?? []) {
          const key = this.storageService.keyFromUrl(url);
          // Skip un-mirrored external URLs (e.g. eBay CDN) — nothing of
          // ours to generate variants for.
          if (!key) continue;
          await this.storageService.queueVariantGeneration(key);
          imagesQueued++;
        }
        await this.catalogProductRepo.update(product.id, {
          imagesVariantsGeneratedAt: new Date(),
        });
        productsQueued++;
      } catch (err) {
        this.logger.warn(
          `Failed to queue variant backfill for catalog product ${product.id}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    const remaining = await this.catalogProductRepo
      .createQueryBuilder('p')
      .where('p.images_variants_generated_at IS NULL')
      .andWhere('p.image_urls IS NOT NULL')
      .andWhere('array_length(p.image_urls, 1) > 0')
      .getCount();

    this.logger.log(
      `Catalog variant backfill: ${productsQueued} products / ${imagesQueued} images queued, ${remaining} products remaining`,
    );

    return {
      productsQueued,
      imagesQueued,
      remaining,
      message:
        remaining > 0
          ? `${remaining} catalog products still need processing. Call again to continue.`
          : 'All catalog products queued for processing',
    };
  }

  /**
   * Public image proxy — streams S3 objects to the browser with proper
   * Content-Type and long-lived cache headers. No auth required so <img> tags
   * can use this directly.
   *
   * GET /storage/serve/mhn/catalog-images/uuid/part/000.jpg
   * GET /storage/serve/mhn/catalog-images/uuid/part/000_medium.webp
   */
  @Get('serve/*key')
  @Public()
  @SkipThrottle({ short: true, medium: true, long: true })
  @HttpCode(HttpStatus.OK)
  async serve(@Req() req: Request, @Res() res: Response) {
    // NestJS wildcard param joins path segments with commas — extract from
    // the raw URL instead to preserve slashes in the S3 key.
    const fullPath = req.url.split('?')[0]; // strip query string
    const prefix = '/api/storage/serve/';
    const idx = fullPath.indexOf(prefix);
    const s3Key =
      idx >= 0
        ? StorageService.decodeKey(fullPath.substring(idx + prefix.length))
        : String(req.params['key'] ?? '')
            .replace(/,/g, '/')
            .replace(/^\//, '');

    if (!s3Key) {
      throw new NotFoundException('Missing S3 key');
    }

    // Overload guard: past this many open image requests, answer 503 at once
    // instead of queueing. A queued request holds an nginx client slot and an
    // upstream slot; on 2026-12-08 ~750 of them filled nginx and took the
    // whole app down (docs/decisions.md). 503s are not cached by nginx, and
    // eBay's fetchers retry them.
    if (this.serveInFlight >= StorageController.MAX_SERVE_IN_FLIGHT) {
      this.noteServeFailure(s3Key, 'too many image requests in flight');
      this.throwUnavailable(res);
    }
    this.serveInFlight++;
    res.once('close', () => {
      this.serveInFlight--;
    });

    // Direct callers may still request the stored .jpg/.png URL. Redirect
    // those requests to the sibling WebP object when it exists so the
    // response URL and cache key match the representation being served.
    const preferredKey = this.preferredWebpKey(s3Key);
    if (
      preferredKey !== s3Key &&
      (await this.storageService.objectExists(preferredKey))
    ) {
      this.redirectToKey(preferredKey, res);
      return;
    }

    try {
      await this.streamObject(s3Key, res);
      return;
    } catch (err: any) {
      // Client left before S3 answered: nothing to send, nothing to log.
      if (res.destroyed) return;
      const code = err?.$metadata?.httpStatusCode;
      const isMissing = code === 404 || err?.name === 'NoSuchKey';
      if (!isMissing) {
        // Timeouts and S3 errors are transient. A 404 here would be cached by
        // nginx for a minute and tell eBay that an existing photo is gone.
        this.noteServeFailure(s3Key, err?.message ?? String(err));
        this.throwUnavailable(res);
      }
    }

    // A WebP source is preferred but optional. If it is missing, redirect to
    // the first available original sibling instead of returning a broken
    // image or streaming a different representation under the .webp URL.
    for (const fallbackKey of this.webpFallbackKeys(s3Key)) {
      if (await this.storageService.objectExists(fallbackKey)) {
        this.redirectToKey(fallbackKey, res);
        return;
      }
    }

    // Self-healing: if a responsive variant (_thumb/_sm/_medium/_lg.webp) is
    // missing, render just that size, answer with it, and leave storing it and
    // making the other sizes to the background. nginx caches the answer 30d.
    let rendered: Buffer | null;
    try {
      rendered = await this.renderMissingVariant(s3Key);
    } catch (err: unknown) {
      if (res.destroyed) return;
      this.noteServeFailure(
        s3Key,
        err instanceof Error ? err.message : String(err),
      );
      this.throwUnavailable(res);
    }
    if (rendered) {
      if (res.destroyed) return;
      res.set({
        'Content-Type': 'image/webp',
        'Content-Length': String(rendered.length),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(rendered);
      return;
    }

    throw new NotFoundException(`Image not found: ${s3Key}`);
  }

  /**
   * Public proxy for NAPA catalog images. The numeric ID is the only caller-
   * controlled input; host, path, format, and size are fixed or allowlisted.
   */
  @Get('napa-image/:imageId')
  @Public()
  @SkipThrottle({ short: true, medium: true, long: true })
  @HttpCode(HttpStatus.OK)
  async serveNapaImage(
    @Param('imageId') imageId: string,
    @Query('preset') requestedPreset: string | undefined,
    @Res() res: Response,
  ) {
    if (!/^\d{1,16}$/.test(imageId)) {
      throw new NotFoundException('NAPA image not found');
    }

    const allowedPresets = new Set([
      'webproof',
      'webprooflarge',
      'webproofxlarge',
    ]);
    const preset =
      requestedPreset && allowedPresets.has(requestedPreset)
        ? requestedPreset
        : 'webprooflarge';
    const imageUrl = new URL(
      `https://media.napaonline.com/is/image/GenuinePartsCompany/${imageId}/`,
    );
    imageUrl.searchParams.set('format', 'webp');
    imageUrl.searchParams.set('preset', preset);

    try {
      const upstream = await fetch(imageUrl, {
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; OmniCore-image-proxy/1.0)',
          Accept: 'image/webp,image/*;q=0.8',
        },
      });
      if (!upstream.ok) {
        throw new NotFoundException('NAPA image unavailable');
      }

      const contentType = (upstream.headers.get('content-type') ?? '')
        .split(';', 1)[0]
        .trim()
        .toLowerCase();
      if (!['image/webp', 'image/jpeg', 'image/png'].includes(contentType)) {
        throw new NotFoundException('NAPA image unavailable');
      }

      const contentLength = Number(upstream.headers.get('content-length') ?? 0);
      if (contentLength > 8 * 1024 * 1024) {
        throw new NotFoundException('NAPA image is too large');
      }

      const image = Buffer.from(await upstream.arrayBuffer());
      if (image.length === 0 || image.length > 8 * 1024 * 1024) {
        throw new NotFoundException('NAPA image unavailable');
      }

      res.set({
        'Content-Type': contentType,
        'Content-Length': String(image.length),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.status(HttpStatus.OK).send(image);
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      this.logger.warn(`NAPA image fetch failed for id=${imageId}`);
      throw new NotFoundException('NAPA image unavailable');
    }
  }

  private preferredWebpKey(s3Key: string): string {
    if (
      StorageController.VARIANT_RE.test(s3Key) ||
      /\.webp$/i.test(s3Key) ||
      !/\.(?:jpe?g|png|gif|bmp|heic|avif)$/i.test(s3Key)
    ) {
      return s3Key;
    }
    return s3Key.replace(/\.[^./]+$/i, '.webp');
  }

  private webpFallbackKeys(s3Key: string): string[] {
    if (!/\.webp$/i.test(s3Key) || StorageController.VARIANT_RE.test(s3Key)) {
      return [];
    }

    const base = s3Key.slice(0, -'.webp'.length);
    return StorageController.WEBP_FALLBACK_EXTS.map((ext) => base + ext);
  }

  /** 503 with Retry-After and no-store, so nginx does not cache it. */
  private throwUnavailable(res: Response): never {
    res.set({ 'Retry-After': '10', 'Cache-Control': 'no-store' });
    throw new ServiceUnavailableException(
      'Image temporarily unavailable, retry shortly',
    );
  }

  /**
   * Log serve failures at most once per 10 s with a count. During a burst
   * there can be thousands a minute (25,000+/h on 2026-12-08).
   */
  private noteServeFailure(s3Key: string, reason: string): void {
    const now = Date.now();
    this.serveFailures.count++;
    if (now - this.serveFailures.loggedAt < 10_000) return;
    const { count } = this.serveFailures;
    this.serveFailures = { count: 0, loggedAt: now };
    this.logger.warn(
      `S3 serve failed ${count}x in the last 10 s (inFlight=${this.serveInFlight}); ` +
        `latest key=${s3Key}: ${reason}`,
    );
  }

  private redirectToKey(s3Key: string, res: Response): void {
    const encodedKey = s3Key
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    res.redirect(
      HttpStatus.TEMPORARY_REDIRECT,
      `/api/storage/serve/${encodedKey}`,
    );
  }

  /**
   * Stream an S3 object to the Express response with long-lived cache
   * headers. Throws on missing object (NoSuchKey) so the caller can react.
   */
  private async streamObject(s3Key: string, res: Response): Promise<void> {
    // The HTTP client (nginx, eBay's image fetcher, a browser) can leave at
    // any time. Abort the S3 request if it leaves before S3 answers, and
    // destroy the S3 body if it leaves mid-stream: a bare `body.pipe(res)`
    // keeps an unread body alive, which holds one of the S3 client's pooled
    // sockets for good (2026-12-07 outage, see docs/decisions.md).
    const abort = new AbortController();
    const onClientGone = () => abort.abort();
    res.once('close', onClientGone);
    let object: Awaited<ReturnType<StorageService['getObjectStream']>>;
    try {
      object = await this.storageService.getObjectStream(s3Key, {
        abortSignal: abort.signal,
      });
    } finally {
      res.off('close', onClientGone);
    }
    const { stream, contentType, contentLength, etag } = object;
    if (res.destroyed || res.writableEnded) {
      (stream as unknown as Readable).destroy?.();
      return;
    }

    res.set({
      'Content-Type': contentType,
      ...(contentLength ? { 'Content-Length': String(contentLength) } : {}),
      ...(etag ? { ETag: etag } : {}),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
    });

    // The S3 SDK returns a Node.js Readable stream. pipeline() (unlike
    // pipe()) destroys the S3 body when the response closes early or either
    // side errors, so the pooled socket is always released.
    const body = stream as any;
    if (typeof body?.pipe === 'function') {
      pipeline(body as Readable, res, (err) => {
        // Mostly clients that left mid-image (eBay's fetchers do it a lot);
        // debug only, so it does not flood the log.
        if (err) {
          this.logger.debug(`S3 stream ended early for key=${s3Key}: ${err.message}`);
        }
      });
    } else {
      // Fallback: buffer and send (shouldn't happen with S3 GetObject)
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.from(chunk as Uint8Array));
      }
      res.send(Buffer.concat(chunks));
    }
  }

  /**
   * On-demand responsive-variant rendering. When a variant
   * (_thumb/_sm/_medium/_lg.webp) is requested but missing from S3, render
   * that one size from the original and return it. The caller answers with it
   * right away; storing it and making the other sizes happens afterwards.
   * Until 2026-12-30 the request waited for the full WebP and all four sizes
   * to be made and stored, about 3 s for a 2 MB PNG.
   *
   * Returns null when there is no usable original (a real 404). Throws on a
   * temporary problem (S3 error, too many renders waiting), which must not be
   * answered with a 404: nginx would cache it for a minute.
   */
  private async renderMissingVariant(
    variantKey: string,
  ): Promise<Buffer | null> {
    const m = variantKey.match(StorageController.VARIANT_RE);
    if (!m) return null;

    const existing = this.variantGenInflight.get(variantKey);
    if (existing) return existing;

    const p = this.doRenderMissingVariant(
      variantKey,
      variantKey.slice(0, -m[0].length),
      `_${m[1]}`,
    );
    this.variantGenInflight.set(variantKey, p);
    try {
      return await p;
    } finally {
      this.variantGenInflight.delete(variantKey);
    }
  }

  private async doRenderMissingVariant(
    variantKey: string,
    base: string,
    suffix: string,
  ): Promise<Buffer | null> {
    const originalKey = await this.findOriginalKey(base);
    if (!originalKey) return null;

    await this.acquireVariantSlot();
    let rendered: Buffer | null;
    try {
      const original = await this.storageService.getObjectBuffer(originalKey);
      try {
        rendered = await this.imageProcessor.renderVariant(original, suffix);
      } catch (err) {
        // The original is damaged: retrying will not help.
        this.logger.warn(
          `On-demand ${suffix} failed for ${originalKey}: ${err instanceof Error ? err.message : err}`,
        );
        return null;
      }
    } finally {
      this.releaseVariantSlot();
    }
    if (rendered) this.storeVariantsLater(variantKey, rendered, originalKey);
    return rendered;
  }

  /** The original a variant is made from: the WebP sibling, else any other. */
  private async findOriginalKey(base: string): Promise<string | null> {
    const [webp, ...others] = StorageController.ORIGINAL_EXTS;
    if (await this.storageService.objectExists(base + webp)) return base + webp;
    const found = await Promise.all(
      others.map((ext) => this.storageService.objectExists(base + ext)),
    );
    const hit = found.indexOf(true);
    return hit >= 0 ? base + others[hit] : null;
  }

  /** Store the rendered size, and queue the others. Never delays the answer. */
  private storeVariantsLater(
    variantKey: string,
    rendered: Buffer,
    originalKey: string,
  ): void {
    // Stored here as well as by the queued job: BullMQ ignores a job whose id
    // ran in the last day, so the job alone could leave this size missing.
    this.storageService
      .putObject(variantKey, rendered, 'image/webp')
      .catch((err: unknown) =>
        this.logger.warn(
          `Could not store ${variantKey}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    void this.storageService.queueVariantGeneration(
      originalKey,
      StorageController.REMAINING_VARIANTS_DELAY_MS,
    );
    this.logger.log(`On-demand picture made for ${variantKey}`);
  }

  private async acquireVariantSlot(): Promise<void> {
    if (this.activeVariantGen < StorageController.MAX_VARIANT_GEN) {
      this.activeVariantGen++;
      return;
    }
    if (
      this.variantGenWaiting.length >= StorageController.MAX_VARIANT_WAITING
    ) {
      throw new Error('too many pictures waiting to be made');
    }
    // releaseVariantSlot() hands its slot over, so the count stays the same.
    await new Promise<void>((resolve) => this.variantGenWaiting.push(resolve));
  }

  private releaseVariantSlot(): void {
    const next = this.variantGenWaiting.shift();
    if (next) next();
    else this.activeVariantGen--;
  }
}
