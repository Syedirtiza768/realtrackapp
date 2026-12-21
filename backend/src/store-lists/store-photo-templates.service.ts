import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import {
  MIN_SIDE,
  readSample,
  type SampleReading,
} from '../channels/ebay/store-photo-render.util.js';
import { StorePhotosService } from '../channels/ebay/store-photos.service.js';
import type {
  PhotoSettingsDto,
  SavePhotoTemplateDto,
} from './store-lists.dto.js';
import { StoreListsService } from './store-lists.service.js';

const FORMATS = ['png', 'jpeg', 'webp'] as const;
/** Previews are sent inside the answer, so they are kept small. */
const PREVIEW_SIDE = 520;

/** Managing a store's photo templates and closing photos. */
@Injectable()
export class StorePhotoTemplatesService {
  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly photos: StorePhotosService,
  ) {}

  async overview(user: User, org: string, storeId: string) {
    await this.lists.resolveStore(user, org, storeId, 'view');
    const [templates, settings, chosen] = await Promise.all([
      this.photos.templates(storeId),
      this.photos.settings(storeId),
      this.db.query<Array<{ choice: string; n: number }>>(
        `SELECT photo_template AS choice, count(*)::int AS n FROM store_list_items
          WHERE store_id = $1 AND photo_template IS NOT NULL GROUP BY 1`,
        [storeId],
      ),
    ]);
    return {
      templates,
      ...settings,
      partsWithOwnChoice: Object.fromEntries(
        chosen.map((c) => [c.choice, c.n]),
      ),
    };
  }

  /** Checks and stores an uploaded sample; says where the photo seems to go. */
  async upload(
    user: User,
    org: string,
    storeId: string,
    body: Buffer | undefined,
    kind: 'template' | 'closing',
  ): Promise<{ url: string } & SampleReading> {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    if (!body?.length)
      throw new BadRequestException('Choose an image to upload');
    let format: string | undefined;
    let reading: SampleReading;
    try {
      format = (await sharp(body).metadata()).format;
      reading = await readSample(body);
    } catch {
      throw new BadRequestException(
        'This file could not be read as an image. Use PNG, JPG or WebP.',
      );
    }
    const known = FORMATS.find((f) => f === format);
    if (!known) throw new BadRequestException('Use a PNG, JPG or WebP image');
    const least = kind === 'template' ? MIN_SIDE : 500;
    if (Math.max(reading.width, reading.height) < least)
      throw new BadRequestException(
        `The image is ${reading.width} × ${reading.height}. Use one with a longest side of at least ${least} pixels, or photos will look blurred on eBay.`,
      );
    return {
      url: await this.photos.storeUpload(storeId, body, known),
      ...reading,
    };
  }

  /** Only files uploaded for this store may be used, never an outside address. */
  private assertOwnUpload(storeId: string, url: string) {
    if (!this.photos.isUpload(storeId, url))
      throw new BadRequestException('Upload the image here first');
  }

  async save(
    user: User,
    storeId: string,
    dto: SavePhotoTemplateDto,
    id?: string,
  ) {
    await this.lists.resolveStore(user, dto.organizationId, storeId, 'operate');
    this.assertOwnUpload(storeId, dto.imageUrl);
    const { x, y, w, h } = dto.area;
    if (x + w > 1.001 || y + h > 1.001)
      throw new BadRequestException(
        'The photo area goes outside the template. Move or shrink it.',
      );
    const reading = await readSample(
      await this.photos.photoBytes(dto.imageUrl),
    );
    const positions = [...new Set(dto.positions)].sort((a, b) => a - b);
    const values = [
      storeId,
      dto.name.trim(),
      dto.imageUrl,
      reading.width,
      reading.height,
      JSON.stringify({ x, y, w, h }),
      dto.layer,
      dto.fit,
      positions,
    ];
    let saved: string | undefined;
    if (id) {
      if (!(await this.photos.template(storeId, id)))
        throw new NotFoundException('This template no longer exists');
      // The version is part of the stored picture's name, so a changed design
      // is never served from pictures made with the old one.
      await this.db.query(
        `UPDATE store_photo_templates
            SET name = $2, image_url = $3, width = $4, height = $5, area = $6::jsonb, layer = $7, fit = $8, positions = $9::int[],
                version = version + 1, updated_at = now()
          WHERE store_id = $1 AND id = $10`,
        [...values, id],
      );
      saved = id;
    } else {
      const [row] = await this.db.query<Array<{ id: string }>>(
        `INSERT INTO store_photo_templates (store_id, name, image_url, width, height, area, layer, fit, positions, created_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::int[], $10) RETURNING id`,
        [...values, user.id],
      );
      saved = row.id;
    }
    await this.lists.event(
      dto.organizationId,
      storeId,
      user.id,
      id ? 'photo_template_changed' : 'photo_template_added',
      [],
      { id: saved, name: dto.name.trim(), positions },
    );
    return this.photos.template(storeId, saved);
  }

  /** Parts that had chosen the template go back to the store's default. */
  async remove(user: User, org: string, storeId: string, id: string) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    const t = await this.photos.template(storeId, id);
    if (!t) throw new NotFoundException('This template no longer exists');
    await this.db.transaction(async (m) => {
      await m.query(
        `UPDATE store_list_items SET photo_template = NULL WHERE store_id = $1 AND photo_template = $2`,
        [storeId, id],
      );
      await m.query(
        `DELETE FROM store_photo_templates WHERE store_id = $1 AND id = $2`,
        [storeId, id],
      );
    });
    await this.lists.event(
      org,
      storeId,
      user.id,
      'photo_template_removed',
      [],
      {
        id,
        name: t.name,
      },
    );
    return { removed: true };
  }

  async saveSettings(user: User, storeId: string, dto: PhotoSettingsDto) {
    const org = dto.organizationId;
    await this.lists.resolveStore(user, org, storeId, 'operate');
    for (const c of dto.closingImages) this.assertOwnUpload(storeId, c.url);
    const id = dto.defaultTemplateId ?? null;
    if (id && !(await this.photos.template(storeId, id)))
      throw new NotFoundException('This template no longer exists');
    const closing = dto.closingImages.map(({ url, name }) => ({ url, name }));
    await this.db.query(
      `INSERT INTO store_photo_settings (store_id, default_template_id, closing_images, updated_by) VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (store_id) DO UPDATE SET default_template_id = EXCLUDED.default_template_id,
         closing_images = EXCLUDED.closing_images, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [storeId, id, JSON.stringify(closing), user.id],
    );
    await this.lists.event(org, storeId, user.id, 'photo_settings', [], {
      defaultTemplateId: id,
      closing: closing.length,
    });
    return this.overview(user, org, storeId);
  }

  /** Which design these parts use when they are published to this store. */
  async choose(
    user: User,
    org: string,
    storeId: string,
    productIds: string[],
    choice: string,
  ) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    if (
      choice !== 'default' &&
      choice !== 'none' &&
      !(await this.photos.template(storeId, choice))
    )
      throw new NotFoundException('This template no longer exists');
    const rows = await this.db.query<Array<{ n: number }>>(
      `WITH done AS (
         UPDATE store_list_items SET photo_template = $3 WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[]) RETURNING 1)
       SELECT count(*)::int AS n FROM done`,
      [storeId, productIds, choice === 'default' ? null : choice],
    );
    return { changed: rows[0].n };
  }

  /** The gallery a part would be published with, as small pictures. */
  async preview(
    user: User,
    org: string,
    storeId: string,
    productId: string,
    choice: string,
  ) {
    await this.lists.resolveStore(user, org, storeId, 'view');
    const [part] = await this.lists.findParts(user, org, [productId]);
    if (!part) throw new NotFoundException('Part was not found');
    const own = (part.imageUrls ?? []).filter((u) => /^https?:/i.test(u));
    if (!own.length)
      throw new BadRequestException('This part has no photos to preview');
    const out = await this.photos.compose(storeId, own, choice);
    const small = async (url: string) => {
      try {
        const body = await sharp(await this.photos.photoBytes(url))
          .rotate()
          .resize(PREVIEW_SIDE, PREVIEW_SIDE, {
            fit: 'inside',
            withoutEnlargement: true,
          })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 80 })
          .toBuffer();
        return `data:image/jpeg;base64,${body.toString('base64')}`;
      } catch {
        return null;
      }
    };
    const pictures: Array<{
      position: number;
      kind: 'photo' | 'designed' | 'closing';
      image: string | null;
    }> = [];
    // One at a time: full-size photos are large and the server is small.
    for (const [i, url] of [...out.photos, ...out.closing].entries())
      pictures.push({
        position: i + 1,
        kind:
          i >= out.photos.length
            ? 'closing'
            : out.designed.includes(i + 1)
              ? 'designed'
              : 'photo',
        image: await small(url),
      });
    return {
      sku: part.sku,
      title: part.title,
      pictures,
      warnings: out.warnings,
    };
  }
}
