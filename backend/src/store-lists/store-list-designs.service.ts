import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { localizeAspectsForMarketplace } from '../channels/ebay/ebay-listing-aspects.util.js';
import {
  ownHtmlProblem,
  renderDesign,
  starterDesigns,
  type StoreDesign,
} from '../channels/ebay/store-design.util.js';
import { StoreDesignsService } from '../channels/ebay/store-designs.service.js';
import { pimImageBase } from '../pim/pim-sources.js';
import { StorageService } from '../storage/storage.service.js';
import { StoreListEnrichService } from './store-list-enrich.service.js';
import type { PreviewDesignDto, SaveDesignDto } from './store-lists.dto.js';
import { StoreListsService } from './store-lists.service.js';

const MAX_DESIGNS = 20;
const FOLDER = 'store-design-images';
/** Every buyer who opens a listing loads this picture, so it is kept small. */
const IMAGE_WIDTH = 1200;

/** Managing a store's listing designs, with a preview on a real part. */
@Injectable()
export class StoreListDesignsService {
  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly enrich: StoreListEnrichService,
    private readonly designs: StoreDesignsService,
    private readonly storage: StorageService,
  ) {}

  async overview(user: User, org: string, storeId: string) {
    const store = await this.lists.resolveStore(user, org, storeId, 'view');
    return {
      designs: await this.designs.list(storeId),
      starters: starterDesigns(store.marketplaceId),
    };
  }

  private folder(storeId: string) {
    return `${pimImageBase()}${this.storage.buildDurableKey(`${FOLDER}/${storeId}/`)}`;
  }

  /** Stores a logo or banner and returns the public address buyers load. */
  async upload(
    user: User,
    org: string,
    storeId: string,
    body: Buffer | undefined,
  ): Promise<{ url: string }> {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    if (!body?.length)
      throw new BadRequestException('Choose an image to upload');
    let image: Buffer;
    try {
      image = await sharp(body)
        .rotate()
        .resize({ width: IMAGE_WIDTH, withoutEnlargement: true })
        .png({ compressionLevel: 9, palette: true, quality: 90 })
        .toBuffer();
    } catch {
      throw new BadRequestException(
        'This file could not be read as an image. Use PNG, JPG or WebP.',
      );
    }
    const name = `${randomUUID()}.png`;
    await this.storage.putObject(
      this.storage.buildDurableKey(`${FOLDER}/${storeId}/${name}`),
      image,
      'image/png',
    );
    return { url: `${this.folder(storeId)}${name}` };
  }

  /** Refuses what eBay would refuse, before it reaches a listing. */
  private check(storeId: string, design: StoreDesign) {
    for (const b of design.blocks) {
      if (b.imageUrl && !b.imageUrl.startsWith(this.folder(storeId)))
        throw new BadRequestException('Upload the image here first');
      const problem =
        b.type === 'html' && b.text ? ownHtmlProblem(b.text) : null;
      if (problem) throw new BadRequestException(problem);
    }
    if (!design.blocks.some((b) => b.type === 'description'))
      throw new BadRequestException(
        'Add the Description block, or buyers will not see the text of the part.',
      );
  }

  async save(user: User, storeId: string, dto: SaveDesignDto, id?: string) {
    const org = dto.organizationId;
    await this.lists.resolveStore(user, org, storeId, 'operate');
    this.check(storeId, dto);
    const name = dto.name.trim();
    const existing = await this.designs.list(storeId);
    if (id && !existing.some((d) => d.id === id))
      throw new NotFoundException('This design no longer exists');
    if (!id && existing.length >= MAX_DESIGNS)
      throw new BadRequestException(
        `A store can have ${MAX_DESIGNS} designs. Delete one first.`,
      );
    const categories = [...new Set(dto.categoryIds ?? [])];
    const taken = existing.find(
      (d) => d.id !== id && d.categoryIds.some((c) => categories.includes(c)),
    );
    if (taken)
      throw new BadRequestException(
        `“${taken.name}” is already used for category ${taken.categoryIds.find((c) => categories.includes(c))}`,
      );
    const values = [
      storeId,
      name,
      JSON.stringify(dto.look),
      JSON.stringify(dto.blocks),
      categories,
      user.id,
    ];
    const [row] = id
      ? ((
          await this.db.query<[Array<{ id: string }>, number]>(
            `UPDATE store_designs SET name = $2, look = $3::jsonb, blocks = $4::jsonb, category_ids = $5::text[],
                    updated_by = $6, version = version + 1, updated_at = now()
              WHERE store_id = $1 AND id = $7 RETURNING id`,
            [...values, id],
          )
        )[0] as Array<{ id: string }>)
      : await this.db.query<Array<{ id: string }>>(
          `INSERT INTO store_designs (store_id, name, look, blocks, category_ids, updated_by)
           VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::text[], $6) RETURNING id`,
          values,
        );
    const saved = await this.designs.get(storeId, row.id);
    await this.lists.event(
      org,
      storeId,
      user.id,
      id ? 'design_changed' : 'design_added',
      [],
      { id: row.id, name, version: saved?.version },
    );
    return saved;
  }

  /** Which design new listings use; null for plain descriptions. */
  async setDefault(
    user: User,
    org: string,
    storeId: string,
    id: string | null,
  ) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    if (id && !(await this.designs.get(storeId, id)))
      throw new NotFoundException('This design no longer exists');
    await this.db.transaction(async (m) => {
      await m.query(
        `UPDATE store_designs SET is_default = false WHERE store_id = $1 AND is_default`,
        [storeId],
      );
      if (id)
        await m.query(
          `UPDATE store_designs SET is_default = true WHERE store_id = $1 AND id = $2`,
          [storeId, id],
        );
    });
    await this.lists.event(org, storeId, user.id, 'design_default', [], { id });
    return this.overview(user, org, storeId);
  }

  async remove(user: User, org: string, storeId: string, id: string) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    const design = await this.designs.get(storeId, id);
    if (!design) throw new NotFoundException('This design no longer exists');
    await this.db.query(
      `DELETE FROM store_designs WHERE store_id = $1 AND id = $2`,
      [storeId, id],
    );
    await this.lists.event(org, storeId, user.id, 'design_removed', [], {
      id,
      name: design.name,
    });
    return { removed: true };
  }

  /** Copies a design to another store the person may change, never as default. */
  async copy(
    user: User,
    org: string,
    storeId: string,
    id: string,
    targetStoreId: string,
  ) {
    await this.lists.resolveStore(user, org, storeId, 'view');
    const target = await this.lists.resolveStore(
      user,
      org,
      targetStoreId,
      'operate',
    );
    const design = await this.designs.get(storeId, id);
    if (!design) throw new NotFoundException('This design no longer exists');
    // Uploaded pictures belong to one store; the logo is another store's anyway.
    const blocks = design.blocks.map((b) => ({
      ...b,
      imageUrl: undefined,
    }));
    await this.save(user, targetStoreId, {
      organizationId: org,
      name: design.name,
      look: design.look,
      blocks,
      categoryIds: [],
    });
    return {
      storeName: target.storeName,
      withoutPictures: design.blocks.some((b) => b.imageUrl),
    };
  }

  /** A part of the list as buyers would see it with this (unsaved) design. */
  async preview(user: User, storeId: string, dto: PreviewDesignDto) {
    const store = await this.lists.resolveStore(
      user,
      dto.organizationId,
      storeId,
      'view',
    );
    this.check(storeId, dto);
    const part = await this.enrich.sample(store, dto.search);
    if (!part)
      throw new NotFoundException(
        dto.search?.trim()
          ? "No part in this store's list matches"
          : 'Add a part to this store first, so the preview has something to show',
      );
    return {
      sku: part.sku,
      title: part.title,
      html: renderDesign(dto, {
        storeName: store.storeName,
        marketplaceId: store.marketplaceId,
        ...part,
        specifics: localizeAspectsForMarketplace(
          part.specifics,
          store.marketplaceId,
        ),
        ...(await this.designs.terms(storeId, store.marketplaceId)),
      }),
    };
  }
}
