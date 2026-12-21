import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { type Args, ToolArgumentError } from './mcp-args.js';
import { verticalsFor, type Vertical } from './mcp-access.js';
import { InternalApiError, type QueryValue } from './mcp-internal-api.js';
import {
  object,
  RichToolResult,
  workspaceProp,
  type ToolCallContext,
  type ToolDefinition,
} from './mcp-tool-kit.js';
import { McpConfig } from './mcp.config.js';

/**
 * Lets the assistant look at product photos (2026-12-19), so Claude itself
 * can identify parts and garments and write titles, item specifics and
 * descriptions, instead of the server calling an AI provider with its own
 * API keys.
 *
 * The item is opened through the regular API as the user, so only photos
 * of items the user can see are returned. Photos are read only from Omni
 * Core storage (through the public /api/storage/serve route) and eBay's
 * image hosts; any other URL is listed but not fetched, so the tool cannot
 * be pointed at arbitrary or internal addresses. Images are downscaled to
 * JPEG before they reach the model.
 */

const MAX_BYTES = 12 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const SIZES = { small: 512, medium: 1024, large: 1600 } as const;

const isEbayHost = (host: string) =>
  /(^|\.)ebayimg\.com$/i.test(host) || /(^|\.)ebaystatic\.com$/i.test(host);

/** eBay thumbnails point at the full-size image. */
const upgradeEbayUrl = (url: string) =>
  url
    .replace('/thumbs/images/', '/images/')
    .replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, '/s-l1600.$1');

export type ImageSource =
  | { kind: 'storage'; key: string }
  | { kind: 'ebay'; url: string }
  | { kind: 'other'; url: string };

@Injectable()
export class McpImageFetcher {
  private readonly logger = new Logger(McpImageFetcher.name);
  private readonly bucket: string;

  constructor(
    private readonly cfg: McpConfig,
    config: ConfigService,
  ) {
    this.bucket = (
      config.get<string>('AWS_S3_BUCKET')?.trim() ||
      config.get<string>('S3_BUCKET')?.trim() ||
      'realtrack-images'
    ).toLowerCase();
  }

  /** Where a stored image URL can be read from, if anywhere. */
  classify(raw: string): ImageSource | null {
    const value = raw.trim();
    if (!value) return null;
    if (value.startsWith('/api/storage/serve/')) {
      return this.storageKey(value.slice('/api/storage/serve/'.length));
    }
    let url: URL;
    try {
      url = new URL(value.startsWith('//') ? `https:${value}` : value);
    } catch {
      return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const host = url.hostname.toLowerCase();
    if (
      host === `${this.bucket}.s3.amazonaws.com` ||
      (host.startsWith(`${this.bucket}.s3.`) && host.endsWith('.amazonaws.com'))
    ) {
      return this.storageKey(url.pathname);
    }
    if (
      (host === 's3.amazonaws.com' ||
        /^s3[.-][a-z0-9-]+\.amazonaws\.com$/.test(host)) &&
      url.pathname.toLowerCase().startsWith(`/${this.bucket}/`)
    ) {
      return this.storageKey(url.pathname.slice(this.bucket.length + 2));
    }
    if (url.pathname.startsWith('/api/storage/serve/')) {
      const own = new URL(this.cfg.baseUrl).hostname.toLowerCase();
      if (host === own) {
        return this.storageKey(
          url.pathname.slice('/api/storage/serve/'.length),
        );
      }
    }
    if (isEbayHost(host) && url.protocol === 'https:') {
      return { kind: 'ebay', url: upgradeEbayUrl(url.toString()) };
    }
    return { kind: 'other', url: url.toString() };
  }

  private storageKey(path: string): ImageSource | null {
    const key = decodeURIComponent(path.replace(/^\/+/, '')).split('?')[0];
    if (!key || key.includes('..')) return null;
    return { kind: 'storage', key };
  }

  /** Reads and downscales one image; throws with a short reason. */
  async fetchImage(
    source: Exclude<ImageSource, { kind: 'other' }>,
    maxSide: number,
  ): Promise<{
    data: string;
    mimeType: 'image/jpeg';
    width: number;
    height: number;
  }> {
    const url =
      source.kind === 'storage'
        ? `${this.cfg.internalApiBase}/storage/serve/${source.key
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`
        : source.url;
    const res = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': 'omni-core-mcp', Accept: 'image/*' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) throw new Error(`not an image (${type})`);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) throw new Error('image too large');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('image too large');
    const out = await sharp(buf, {
      failOn: 'none',
      limitInputPixels: 80_000_000,
    })
      .rotate()
      .resize({
        width: maxSide,
        height: maxSide,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 78 })
      .toBuffer({ resolveWithObject: true });
    return {
      data: out.data.toString('base64'),
      mimeType: 'image/jpeg',
      width: out.info.width,
      height: out.info.height,
    };
  }
}

export interface ImageToolHost {
  get(
    ctx: ToolCallContext,
    path: string,
    query?: Record<string, QueryValue>,
  ): Promise<unknown>;
  images: McpImageFetcher;
}

/** Photo URLs and a label of one catalogue item, read as the user. */
async function itemPhotos(
  host: ImageToolHost,
  ctx: ToolCallContext,
  vertical: Vertical,
  id: string,
  workspaceId?: string,
): Promise<{ title?: string; sku?: string; urls: string[] }> {
  if (vertical === 'automotive') {
    let res: {
      listing?: {
        title?: string;
        customLabelSku?: string;
        itemPhotoUrl?: string | null;
      };
      catalogProduct?: { imageUrls?: string[] | null } | null;
    };
    try {
      res = (await host.get(ctx, `/listings/${id}`)) as typeof res;
    } catch (err) {
      // Store lists know a part by its catalogue product id.
      if (!(err instanceof InternalApiError) || err.status !== 404) throw err;
      const p = (await host.get(ctx, `/catalog-products/${id}`)) as {
        title?: string;
        sku?: string;
        imageUrls?: string[] | null;
      };
      return { title: p.title, sku: p.sku, urls: p.imageUrls ?? [] };
    }
    const fromListing = (res.listing?.itemPhotoUrl ?? '')
      .split('|')
      .map((u) => u.trim())
      .filter(Boolean);
    const urls = fromListing.length
      ? fromListing
      : (res.catalogProduct?.imageUrls ?? []).filter(Boolean);
    return {
      title: res.listing?.title,
      sku: res.listing?.customLabelSku,
      urls,
    };
  }
  const base =
    vertical === 'fashion'
      ? '/fashion/catalog'
      : '/business-industrial/catalog';
  const item = (await host.get(ctx, `${base}/products/${id}`, {
    organizationId: workspaceId,
  })) as { title?: string; sku?: string; imageUrls?: string[] };
  return { title: item.title, sku: item.sku, urls: item.imageUrls ?? [] };
}

export function imageTools(host: ImageToolHost): ToolDefinition[] {
  return [
    {
      name: 'get_item_images',
      title: 'Look at item photos',
      description:
        'Returns the photos of one catalogue item as images you can look at (downscaled JPEG), plus their URLs. Use it to identify the part or garment, read labels, tags, part numbers and condition, and check that photos match the listing before you propose item details. Photos from storage and eBay are shown; other hosts are only listed.',
      schema: (p) =>
        object(
          {
            vertical: { type: 'string', enum: verticalsFor(p) },
            id: {
              type: 'string',
              format: 'uuid',
              description:
                'Item id from search_catalog, or (automotive) catalogProductId from the store list tools.',
            },
            workspaceId: workspaceProp,
            from: {
              type: 'integer',
              minimum: 1,
              maximum: 24,
              default: 1,
              description: 'First photo number (1 = main photo).',
            },
            count: { type: 'integer', minimum: 1, maximum: 6, default: 4 },
            size: {
              type: 'string',
              enum: ['small', 'medium', 'large'],
              default: 'medium',
              description:
                'small 512px, medium 1024px, large 1600px (for reading small print).',
            },
          },
          ['vertical', 'id'],
        ),
      available: (p) => verticalsFor(p).length > 0,
      run: async (args: Args, ctx) => {
        const vertical = args.vertical as Vertical;
        if (!verticalsFor(ctx.permissions).includes(vertical)) {
          throw new ToolArgumentError(`No access to the ${vertical} catalog`);
        }
        const item = await itemPhotos(
          host,
          ctx,
          vertical,
          args.id as string,
          args.workspaceId as string | undefined,
        );
        const from = ((args.from as number | undefined) ?? 1) - 1;
        const count = (args.count as number | undefined) ?? 4;
        const maxSide =
          SIZES[(args.size as keyof typeof SIZES | undefined) ?? 'medium'];
        const chosen = item.urls.slice(from, from + count);
        const images: { data: string; mimeType: string }[] = [];
        const photos = await Promise.all(
          chosen.map(async (url, i) => {
            const n = from + i + 1;
            const source = host.images.classify(url);
            if (!source)
              return { n, url, shown: false, reason: 'unreadable URL' };
            if (source.kind === 'other') {
              return { n, url, shown: false, reason: 'host not allowed' };
            }
            try {
              const img = await host.images.fetchImage(source, maxSide);
              return { n, url, shown: true, img };
            } catch (err) {
              return { n, url, shown: false, reason: (err as Error).message };
            }
          }),
        );
        const list = photos.map((p) => {
          if ('img' in p && p.img) {
            images.push({ data: p.img.data, mimeType: p.img.mimeType });
            return {
              photo: p.n,
              url: p.url,
              shown: true,
              width: p.img.width,
              height: p.img.height,
            };
          }
          return {
            photo: p.n,
            url: p.url,
            shown: false,
            reason: (p as { reason?: string }).reason,
          };
        });
        return new RichToolResult(
          {
            item: { vertical, id: args.id, title: item.title, sku: item.sku },
            totalPhotos: item.urls.length,
            photos: list,
            note:
              item.urls.length > from + count
                ? `More photos: call again with from=${from + count + 1}.`
                : undefined,
          },
          images,
        );
      },
    },
  ];
}
