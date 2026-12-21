import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { safeDownload } from '../../mcp/mcp-image-stager.js';
import { StorageService } from '../../storage/storage.service.js';
import { EBAY_MAX_LISTING_IMAGES } from './ebay-listing-images.util.js';
import {
  renderDesign,
  type PhotoArea,
  type PhotoDesign,
  type PhotoFit,
  type PhotoLayer,
} from './store-photo-render.util.js';

export type StorePhotoTemplate = PhotoDesign & {
  id: string;
  storeId: string;
  name: string;
  imageUrl: string;
  width: number;
  height: number;
  /** 1 = the first photo buyers see. */
  positions: number[];
  version: number;
};
export type ClosingImage = { url: string; name: string };
export type StorePhotoSettings = {
  defaultTemplateId: string | null;
  closingImages: ClosingImage[];
};
/** 'default' = the store's default design, 'none' = no design, or a design id. */
export type PhotoTemplateChoice = string;

export type ComposedPhotos = {
  /** The gallery with the design on the chosen photos, without closing photos. */
  photos: string[];
  closing: string[];
  /** Photos that carry the design, counted from 1. */
  designed: number[];
  warnings: string[];
  /** True when the result differs from the photos given. */
  changed: boolean;
};

type TemplateRow = {
  id: string;
  store_id: string;
  name: string;
  image_url: string;
  width: number;
  height: number;
  area: PhotoArea;
  layer: PhotoLayer;
  fit: PhotoFit;
  positions: number[];
  version: number;
};

const RENDER_FOLDER = 'store-photo-renders';
const UPLOAD_FOLDER = 'store-photo-templates';

const fromRow = (r: TemplateRow): StorePhotoTemplate => ({
  id: r.id,
  storeId: r.store_id,
  name: r.name,
  imageUrl: r.image_url,
  width: r.width,
  height: r.height,
  area: r.area,
  layer: r.layer,
  fit: r.fit,
  positions: r.positions,
  version: r.version,
});

/** What identifies a listing's gallery: its SKU, else its eBay item number. */
export const listingKey = (
  sku: string | null | undefined,
  itemId?: string | null,
) => (sku?.trim() ? `sku:${sku.trim()}` : `item:${itemId}`);

/**
 * A store's photo designs and closing photos (docs/product/store-workspace.md).
 * Every publish to the store goes through `forPublish`; live listings are
 * changed by StoreLiveService. A store without settings is left untouched.
 */
@Injectable()
export class StorePhotosService {
  private readonly logger = new Logger(StorePhotosService.name);

  constructor(
    private readonly db: DataSource,
    private readonly storage: StorageService,
  ) {}

  // ─── Settings ───

  async templates(storeId: string): Promise<StorePhotoTemplate[]> {
    const rows = await this.db.query<TemplateRow[]>(
      `SELECT * FROM store_photo_templates WHERE store_id = $1 ORDER BY created_at, id`,
      [storeId],
    );
    return rows.map(fromRow);
  }

  async template(
    storeId: string,
    id: string,
  ): Promise<StorePhotoTemplate | null> {
    const [row] = await this.db.query<TemplateRow[]>(
      `SELECT * FROM store_photo_templates WHERE store_id = $1 AND id = $2`,
      [storeId, id],
    );
    return row ? fromRow(row) : null;
  }

  async settings(storeId: string): Promise<StorePhotoSettings> {
    const [row] = await this.db.query<
      Array<{ id: string | null; closing: ClosingImage[] }>
    >(
      `SELECT default_template_id AS id, closing_images AS closing FROM store_photo_settings WHERE store_id = $1`,
      [storeId],
    );
    return {
      defaultTemplateId: row?.id ?? null,
      closingImages: row?.closing ?? [],
    };
  }

  /** Stores an uploaded design or closing photo and returns its address. */
  async storeUpload(
    storeId: string,
    body: Buffer,
    format: 'png' | 'jpeg' | 'webp',
  ): Promise<string> {
    const ext = format === 'jpeg' ? 'jpg' : format;
    const key = this.storage.buildDurableKey(
      `${UPLOAD_FOLDER}/${storeId}/${randomUUID()}.${ext}`,
    );
    await this.storage.putObject(key, body, `image/${format}`);
    return this.storage.getCdnUrl(key);
  }

  /** True for a file uploaded here for this store. */
  isUpload(storeId: string, url: string): boolean {
    const key = this.storage.keyFromUrl(url);
    return !!key?.startsWith(
      this.storage.buildDurableKey(`${UPLOAD_FOLDER}/${storeId}/`),
    );
  }

  // ─── Applying a design ───

  async photoBytes(url: string): Promise<Buffer> {
    const key = this.storage.keyFromUrl(url);
    return key
      ? this.storage.getObjectBuffer(key)
      : (await safeDownload(url.replace(/^http:/i, 'https:'))).body;
  }

  private isRender(url: string) {
    return url.includes(`/${RENDER_FOLDER}/`);
  }

  /** The stored photo-with-design; made once per photo and design version. */
  private async render(
    t: StorePhotoTemplate,
    design: () => Promise<Buffer>,
    photoUrl: string,
  ): Promise<string> {
    const identity = this.storage.keyFromUrl(photoUrl) ?? photoUrl;
    const digest = createHash('sha256').update(identity).digest('hex');
    const key = this.storage.buildDurableKey(
      `${RENDER_FOLDER}/${t.storeId}/${t.id}-v${t.version}/${digest.slice(0, 40)}.jpg`,
    );
    if (!(await this.storage.objectExists(key))) {
      const body = await renderDesign(
        await design(),
        await this.photoBytes(photoUrl),
        t,
      );
      await this.storage.putObject(key, body, 'image/jpeg');
    }
    return this.storage.getCdnUrl(key);
  }

  /** Puts the chosen design on a gallery and adds the store's closing photos. */
  async compose(
    storeId: string,
    photos: string[],
    choice: PhotoTemplateChoice = 'default',
  ): Promise<ComposedPhotos> {
    const settings = await this.settings(storeId);
    const id = choice === 'default' ? settings.defaultTemplateId : choice;
    const t = id && id !== 'none' ? await this.template(storeId, id) : null;
    const warnings: string[] = [];
    if (choice !== 'default' && choice !== 'none' && !t)
      throw new Error('This photo template no longer exists');

    const closing = settings.closingImages.map((c) => c.url);
    // Closing photos always fit; the gallery gives up its last photos instead.
    const room = Math.max(1, EBAY_MAX_LISTING_IMAGES - closing.length);
    const own = photos.filter((url) => !closing.includes(url));
    if (own.length > room)
      warnings.push(
        `eBay allows ${EBAY_MAX_LISTING_IMAGES} photos: the last ${own.length - room} were left out`,
      );
    const out = own.slice(0, room);
    const designed: number[] = [];
    if (t) {
      let loaded: Promise<Buffer> | null = null;
      const design = () => (loaded ??= this.photoBytes(t.imageUrl));
      for (const position of [...new Set(t.positions)].sort((a, b) => a - b)) {
        const url = out[position - 1];
        if (!url || this.isRender(url)) continue;
        try {
          out[position - 1] = await this.render(t, design, url);
          designed.push(position);
        } catch (err) {
          warnings.push(
            `Photo ${position} was left as it is: ${(err as Error).message}`,
          );
        }
      }
    }
    return {
      photos: out,
      closing,
      designed,
      warnings,
      changed: designed.length > 0 || closing.length > 0,
    };
  }

  /**
   * The gallery for a publish. A part can carry its own choice of design; the
   * photos before the design are kept so a later change starts from them.
   */
  async forPublish(
    storeId: string,
    sku: string,
    photos: string[],
  ): Promise<ComposedPhotos | null> {
    const [part] = await this.db.query<Array<{ choice: string | null }>>(
      `SELECT i.photo_template AS choice
         FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
        WHERE i.store_id = $1 AND p.sku = $2 LIMIT 1`,
      [storeId, sku],
    );
    const settings = await this.settings(storeId);
    const choice = part?.choice ?? 'default';
    if (
      !settings.closingImages.length &&
      (choice === 'none' ||
        (choice === 'default' && !settings.defaultTemplateId))
    ) {
      await this.forgetOriginals(storeId, listingKey(sku));
      return null;
    }
    const result = await this.compose(storeId, photos, choice);
    if (result.warnings.length)
      this.logger.warn(
        `Photos for ${sku} in store ${storeId}: ${result.warnings.join('; ')}`,
      );
    return result.changed ? result : null;
  }

  // ─── Photos before the design ───

  async originals(storeId: string, key: string): Promise<string[] | null> {
    const [row] = await this.db.query<Array<{ urls: string[] }>>(
      `SELECT urls FROM store_photo_originals WHERE store_id = $1 AND listing_key = $2`,
      [storeId, key],
    );
    return row?.urls?.length ? row.urls : null;
  }

  async saveOriginals(storeId: string, key: string, urls: string[]) {
    await this.db.query(
      `INSERT INTO store_photo_originals (store_id, listing_key, urls) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (store_id, listing_key) DO UPDATE SET urls = EXCLUDED.urls, updated_at = now()`,
      [storeId, key, JSON.stringify(urls)],
    );
  }

  async forgetOriginals(storeId: string, key: string) {
    await this.db.query(
      `DELETE FROM store_photo_originals WHERE store_id = $1 AND listing_key = $2`,
      [storeId, key],
    );
  }
}
