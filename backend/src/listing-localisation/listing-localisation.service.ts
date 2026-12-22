import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import type { User } from '../auth/entities/user.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { listingSite, type ListingSite } from '../common/marketplaces/listing-locale.js';
import { OpenAiService } from '../common/openai/openai.service.js';
import { parseFitmentEntry } from '../fitment/fitment-mvl.util.js';
import { ListingOrigin, ListingRecord } from '../listings/listing-record.entity.js';
import { fromBasePrice, normaliseMarketplace } from '../listings/utils/marketplace-price.js';
import {
  localisationProblems,
  localisationPrompt,
  shortenTitle,
  type CanonicalPart,
  type LocalisedText,
} from './listing-localisation.util.js';

export interface LocalisationResult {
  site: ListingSite;
  status: 'written' | 'created' | 'failed';
  listingId?: string;
  title?: string;
  /** Why nothing was stored for this site. */
  problems?: string[];
}

const MAX_VEHICLE_LINES = 40;

@Injectable()
export class ListingLocalisationService {
  private readonly logger = new Logger(ListingLocalisationService.name);

  constructor(
    @InjectRepository(CatalogProduct)
    private readonly productRepo: Repository<CatalogProduct>,
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    private readonly openAi: OpenAiService,
    private readonly scope: AutomotiveAccessScopeService,
  ) {}

  /**
   * Write the AU, UK or German version of a part from its product record.
   * Only that site's listing row changes: never the product, the US version,
   * a store's own text or a live listing. A version that fails the checks is
   * not stored, so a site never gets another language's text by accident.
   */
  async localise(sku: string, marketplaces: string[], user: User): Promise<LocalisationResult[]> {
    const sites = [...new Set(marketplaces.map((m) => listingSite(m)))];
    if (!sites.length || sites.some((s) => s === null || s === 'US'))
      throw new BadRequestException('Choose AU, UK or DE. The US version is written from the product itself.');

    const product = await this.findProduct(sku, user);
    const rows = await this.findRows(sku, user);
    const part = canonicalPart(product);

    const results: LocalisationResult[] = [];
    for (const site of sites as ListingSite[]) {
      try {
        const { text, problems } = await this.write(part, site);
        if (problems.length) {
          results.push({ site, status: 'failed', problems });
          continue;
        }
        results.push(await this.store(product, rows, site, text));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Localising ${sku} for ${site} failed: ${message}`);
        results.push({ site, status: 'failed', problems: ['The text could not be written or saved. Try again.'] });
      }
    }
    return results;
  }

  /** Up to three answers, each retry saying what was wrong with the last. */
  private async write(part: CanonicalPart, site: ListingSite) {
    const prompt = localisationPrompt(part, site);
    let user = prompt.user;
    let text: LocalisedText = { title: '', description: '', partType: '' };
    let problems: string[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await this.openAi.chat({
        systemPrompt: prompt.system,
        userPrompt: user,
        listingText: true,
        jsonMode: true,
        temperature: 0.3,
        maxTokens: 2000,
        costLane: 'listing-localisation',
      });
      const answer = (response.content ?? {}) as Record<string, unknown>;
      const read = (key: string) => (typeof answer[key] === 'string' ? (answer[key] as string).trim() : '');
      text = { title: shortenTitle(read('title')), description: read('description'), partType: read('partType') };
      problems = localisationProblems(text, part, site);
      if (!problems.length) break;
      user = `${prompt.user}\n\nYour last answer was refused. Fix all of this:\n- ${problems.join('\n- ')}\nLast answer:\n${JSON.stringify(text)}`;
    }
    return { text, problems };
  }

  private async store(
    product: CatalogProduct,
    rows: ListingRecord[],
    site: ListingSite,
    text: LocalisedText,
  ): Promise<LocalisationResult> {
    const content = {
      title: text.title,
      description: text.description,
      ...(text.partType ? { cType: text.partType } : {}),
    };
    const existing = rows.filter((row) => siteOf(row) === site);
    if (existing.length) {
      // save, not update: the version number must move so an open editor
      // does not silently put the old text back.
      for (const row of existing) await this.listingRepo.save(Object.assign(row, content));
      return { site, status: 'written', listingId: existing[0].id, title: text.title };
    }

    const base = rows.find((row) => siteOf(row) === 'US') ?? rows[0];
    // Without a rate for the site's currency the row has no price of its own,
    // and publishing converts the product's price.
    const price = fromBasePrice(product.price != null ? Number(product.price) : null, site);
    const created = await this.listingRepo.save(
      this.listingRepo.create({
        organizationId: product.organizationId ?? base?.organizationId ?? null,
        teamId: base?.teamId ?? product.teamId ?? null,
        vertical: base?.vertical ?? product.vertical ?? null,
        sourceFileName: `localise-${site.toLowerCase()}`,
        sourceFilePath: `localise:${product.id}/${site}`,
        sheetName: `Localise ${product.id}`,
        // A deleted earlier version keeps its row, so the number must differ.
        sourceRowNumber: Math.floor(Date.now() / 1000),
        origin: base?.origin ?? ListingOrigin.PIPELINE_IMPORT,
        action: 'Add',
        customLabelSku: product.sku,
        marketplace: site,
        status: 'draft',
        ...content,
        cType: text.partType || base?.cType || product.partType,
        categoryId: base?.categoryId ?? product.categoryId,
        categoryName: base?.categoryName ?? product.categoryName,
        conditionId: base?.conditionId ?? product.conditionId,
        startPrice: price != null ? String(price) : null,
        startPriceNum: price,
        quantity: product.quantity != null ? String(product.quantity) : null,
        quantityNum: product.quantity,
        itemPhotoUrl: product.imageUrls?.length ? product.imageUrls.join('|') : null,
        cBrand: product.brand,
        cManufacturerPartNumber: product.mpn,
        cOeOemPartNumber: product.oemPartNumber,
        cPlacement: product.placement,
        cMaterial: product.material,
        cFeatures: product.features,
        location: base?.location ?? product.location,
        format: base?.format ?? product.format,
        duration: base?.duration ?? product.duration,
      }),
    );
    rows.push(created);
    return { site, status: 'created', listingId: created.id, title: text.title };
  }

  private async findProduct(sku: string, user: User): Promise<CatalogProduct> {
    const qb = this.productRepo.createQueryBuilder('p').where('p.sku = :sku', { sku });
    const access = await this.scope.buildFilter(user, 'p');
    if (access) qb.andWhere(access.sql, access.params);
    const product = await qb.getOne();
    if (!product) throw new NotFoundException(`Catalog product with SKU ${sku} not found`);
    if (product.vertical && product.vertical !== 'automotive')
      throw new BadRequestException('Only auto parts can be written for other sites here.');
    return product;
  }

  private async findRows(sku: string, user: User): Promise<ListingRecord[]> {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .where('l.customLabelSku = :sku', { sku })
      .andWhere('l.deletedAt IS NULL')
      .andWhere("(l.vertical IS NULL OR l.vertical = 'automotive')");
    const access = await this.scope.buildFilter(user, 'l');
    if (access) qb.andWhere(access.sql, access.params);
    return qb.orderBy('l.updatedAt', 'DESC').getMany();
  }
}

const siteOf = (row: ListingRecord): ListingSite | null =>
  listingSite(normaliseMarketplace(row.marketplace));

/** The product record as the facts a site version is written from. */
export function canonicalPart(product: CatalogProduct): CanonicalPart {
  const vehicles = new Map<string, number[]>();
  for (const raw of product.fitmentData ?? []) {
    // Rows held for review were not confirmed for this part.
    if (raw.HeldReason) continue;
    const entry = parseFitmentEntry(raw);
    if (!entry?.make || !entry.model) continue;
    const key = `${entry.make} ${entry.model}`.trim();
    const years = vehicles.get(key) ?? [];
    if (Number(entry.year)) years.push(Number(entry.year));
    vehicles.set(key, years);
  }
  const lines = [...vehicles].slice(0, MAX_VEHICLE_LINES).map(([name, years]) => {
    if (!years.length) return name;
    const from = Math.min(...years);
    const to = Math.max(...years);
    return `${name} ${from === to ? from : `${from}-${to}`}`;
  });
  const donor = [product.donorYear, product.donorMake, product.donorModel].filter(Boolean).join(' ');
  return {
    sku: product.sku ?? '',
    title: product.title,
    description: product.description?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000) || null,
    brand: product.brand,
    mpn: product.mpn,
    oemPartNumber: product.oemPartNumber,
    partType: product.partType,
    placement: product.placement,
    material: product.material,
    color: null,
    features: product.features,
    condition: product.conditionLabel ?? product.conditionId,
    donorVehicle: donor || null,
    vehicles: lines,
  };
}
