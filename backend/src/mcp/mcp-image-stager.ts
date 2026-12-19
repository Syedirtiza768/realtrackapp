import { Injectable } from '@nestjs/common';
import { lookup } from 'node:dns';
import { createHash } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import sharp from 'sharp';
import { StorageService } from '../storage/storage.service.js';
import type { Vertical } from './mcp-access.js';
import { McpImageFetcher } from './mcp-image-tools.js';

/**
 * Stores images an AI assistant proposes to add to a catalogue item
 * (2026-12-19). The bytes are fetched now, checked, and stored under the
 * same durable naming the catalogue mirror uses (catalog-images/<ns>/...),
 * so the approval page can show them. After approval the run queues the
 * standard WebP variant generation (_thumb/_sm/_medium/_lg) for each image,
 * exactly as catalogue imports and photo uploads do, and attaches the
 * image through the vertical's normal route.
 *
 * Downloads are safe against SSRF from prompt-injected URLs: https only,
 * every address the host resolves to must be public (checked inside the
 * socket's own DNS lookup, so a rebinding answer cannot slip in between),
 * at most 3 redirects, each checked again, 15 MB, 20 s.
 */

const MAX_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
/** eBay needs at least 500 px on the longest side. */
export const MIN_LONGEST_SIDE = 500;
const FORMATS: Record<string, { ext: string; mime: string }> = {
  jpeg: { ext: '.jpg', mime: 'image/jpeg' },
  png: { ext: '.png', mime: 'image/png' },
  webp: { ext: '.webp', mime: 'image/webp' },
};

export class ImageStageError extends Error {}

export interface StagedImage {
  key: string;
  /** Stored URL, the same shape catalogue images use. */
  url: string;
  /** For the approval page (public serve route of this server). */
  previewPath: string;
  width: number;
  height: number;
  bytes: number;
  source: string;
}

/** Private, loopback, link-local, CGNAT, benchmark and multicast addresses. */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('::ffff:')) return isPrivateAddress(lower.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(lower);
  }
  return true;
}

/** DNS lookup for the socket that refuses any non-public answer. */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses as unknown as { address: string; family: number }[];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (!list.length || bad) {
      return callback(
        new ImageStageError(`${hostname} resolves to a non-public address`),
        '',
        0,
      );
    }
    if ((options as { all?: boolean }).all) {
      return (callback as unknown as (e: null, a: unknown) => void)(null, list);
    }
    callback(null, list[0].address, list[0].family);
  });
};

/** GET over https with the public-only lookup; follows checked redirects. */
export async function safeDownload(
  raw: string,
  redirects = 0,
): Promise<{ body: Buffer; contentType: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ImageStageError('not a URL');
  }
  if (url.protocol !== 'https:') throw new ImageStageError('only https images');
  if (url.username || url.password)
    throw new ImageStageError('credentials in URL');
  if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
    throw new ImageStageError('IP-address URLs are not accepted');
  }
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        lookup: publicOnlyLookup,
        timeout: TIMEOUT_MS,
        headers: { 'User-Agent': 'omni-core-mcp/1.0', Accept: 'image/*' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) {
            return reject(new ImageStageError('too many redirects'));
          }
          const next = new URL(res.headers.location, url).toString();
          safeDownload(next, redirects + 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          return reject(new ImageStageError(`HTTP ${status}`));
        }
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared > MAX_BYTES) {
          res.destroy();
          return reject(new ImageStageError('image larger than 15 MB'));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            res.destroy();
            reject(new ImageStageError('image larger than 15 MB'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          resolve({
            body: Buffer.concat(chunks),
            contentType: String(res.headers['content-type'] ?? ''),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new ImageStageError('timed out')));
    req.on('error', (err) =>
      reject(
        err instanceof ImageStageError ? err : new ImageStageError(err.message),
      ),
    );
    req.end();
  });
}

@Injectable()
export class McpImageStager {
  constructor(
    private readonly storage: StorageService,
    private readonly images: McpImageFetcher,
  ) {}

  /**
   * Fetches one image (from Omni Core storage, or any public https URL),
   * checks it, and stores it under catalog-images/mcp/<vertical>/<item>/.
   */
  async stage(
    source: string,
    vertical: Vertical,
    itemId: string,
  ): Promise<StagedImage> {
    const classified = this.images.classify(source);
    if (!classified) throw new ImageStageError('unreadable URL');
    let body: Buffer;
    if (classified.kind === 'storage') {
      if (classified.key.includes('..')) throw new ImageStageError('bad key');
      body = await this.storage.getObjectBuffer(classified.key).catch(() => {
        throw new ImageStageError('not found in Omni Core storage');
      });
    } else {
      body = (await safeDownload(classified.url)).body;
    }
    if (body.length > MAX_BYTES)
      throw new ImageStageError('image larger than 15 MB');
    let meta: sharp.Metadata;
    try {
      meta = await sharp(body, {
        failOn: 'error',
        limitInputPixels: 80_000_000,
      }).metadata();
    } catch {
      throw new ImageStageError('not a readable image');
    }
    const format = FORMATS[meta.format ?? ''];
    if (!format) {
      throw new ImageStageError(
        `format ${meta.format ?? 'unknown'} not accepted (JPEG, PNG, WebP)`,
      );
    }
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (Math.max(width, height) < MIN_LONGEST_SIDE) {
      throw new ImageStageError(
        `too small (${width}×${height}); eBay needs ${MIN_LONGEST_SIDE}px on the longest side`,
      );
    }
    const digest = createHash('sha256').update(body).digest('hex');
    const key = this.storage.mirroredObjectKey(
      `mcp/${vertical}/${itemId}`,
      digest,
      format.ext,
    );
    if (!(await this.storage.objectExists(key))) {
      await this.storage.putObject(key, body, format.mime);
    }
    return {
      key,
      url: this.storage.getCdnUrl(key),
      previewPath: `/api/storage/serve/${key}`,
      width,
      height,
      bytes: body.length,
      source,
    };
  }

  /** Queues the standard WebP variants (idempotent per key). */
  async queueVariants(keys: string[]): Promise<void> {
    for (const key of keys) await this.storage.queueVariantGeneration(key);
  }
}
