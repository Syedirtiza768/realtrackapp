import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import {
  buildListingAspects,
  storedItemSpecifics,
} from '../channels/ebay/ebay-listing-aspects.util.js';
import {
  buildEbayListingDescription,
  EBAY_OFFER_DESCRIPTION_MAX_LENGTH,
  truncateEbayTitle,
} from '../channels/ebay/ebay-listing-text.util.js';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import {
  parseFitmentEntry,
  selectPublishFitmentSource,
  serializeValidatedFitmentRow,
} from '../fitment/fitment-mvl.util.js';
import { marketplaceKeyForEbay } from '../listings/utils/marketplace-price.js';
import { pimImageBase } from '../pim/pim-sources.js';
import { updateReturning } from '../common/utils/update-returning.js';
import {
  CLEAR,
  ENRICH_FIELDS,
  MAX_VEHICLES,
  describeVehicles,
  fieldHash,
  formatSpecifics,
  groupVehicles,
  isTagOf,
  mergeSpecifics,
  readConditionNote,
  readDescription,
  readPrice,
  readSpecifics,
  readTitle,
  readVersion,
  readYears,
  unknownPartNumbers,
  versionCode,
  type EnrichField,
  type EnrichValues,
  type Specifics,
  type Vehicle,
} from './store-list-enrich.util.js';
import {
  LOW_PRICE_RATIO,
  StoreListPricesService,
} from './store-list-prices.service.js';
import { StoreListSpecificsService } from './store-list-specifics.service.js';
import { sourceRowJoin } from './store-list.sql.js';
import type {
  ApplyImportDto,
  ExportPartsDto,
  ImportRowDto,
  ImportRowsQueryDto,
  PreviewImportDto,
} from './store-lists.dto.js';
import { StoreListsService, type StoreRow } from './store-lists.service.js';

/** Parts read per export call; the page asks again for the next ones. */
export const EXPORT_PAGE = 200;
/** Parts in one import. */
export const MAX_IMPORT_ROWS = 2000;
const IMPORT_PAGE = 50;
const PHOTOS_PER_PART = 12;

/** Where each field is kept in listing_store_overrides. */
const COLUMN: Record<EnrichField, { name: string; type: string }> = {
  title: { name: 'title_override', type: 'text' },
  description: { name: 'description_override', type: 'text' },
  specifics: { name: 'aspect_overrides', type: 'jsonb' },
  category: { name: 'category_id_override', type: 'text' },
  conditionNote: { name: 'condition_note_override', type: 'text' },
  price: { name: 'price_override', type: 'numeric' },
  vehicles: { name: 'fitment_override', type: 'jsonb' },
};

const LABEL: Record<EnrichField, string> = {
  title: 'title',
  description: 'description',
  specifics: 'item specifics',
  category: 'category',
  conditionNote: 'condition note',
  price: 'price',
  vehicles: 'vehicles',
};

const DONE = 'This import was already saved or undone. Reload the page.';

type Raw = Partial<Record<EnrichField, unknown>>;
type Part = {
  id: string;
  sku: string;
  live: boolean;
  /** What a publish to this store would send now. */
  values: EnrichValues;
  /** The store's own values as stored; null where the PIM value is used. */
  raw: Record<EnrichField, unknown>;
  pimPrice: number | null;
  priceSetAgainst: string | null;
  ref: {
    pimTitle: string;
    brand: string | null;
    mpn: string | null;
    oemPartNumber: string | null;
    partType: string | null;
    placement: string | null;
    condition: string | null;
    categoryName: string | null;
    quantity: number;
    photos: string[];
  };
};

type PartRow = {
  id: string;
  sku: string;
  live: boolean;
  price_set_against: string | null;
  title: string | null;
  pim_title: string | null;
  description: string | null;
  category: string | null;
  category_name: string | null;
  brand: string | null;
  mpn: string | null;
  part_type: string | null;
  upc: string | null;
  row_oem: string | null;
  oem_part_number: string | null;
  placement: string | null;
  condition_label: string | null;
  quantity: number;
  image_urls: string[] | null;
  fitment_data: Record<string, unknown>[] | null;
  fitment_rows: Record<string, unknown>[] | null;
  vertical_attributes: Record<string, unknown> | null;
} & { [K in `o_${EnrichField}`]: unknown };

type VehicleCheck = {
  valid: Vehicle[];
  unknown: string[];
  changed: number;
  problems: string[];
};

type RowResult = {
  status: 'ok' | 'conflict' | 'unchanged' | 'refused';
  lowPrice: boolean;
  messages: string[];
  changes: Record<string, { before: string; after: string | null }>;
  newValues: Raw;
  seen: Record<string, string>;
};

export type ImportSummary = {
  id: string;
  fileName: string;
  status: 'preview' | 'applied' | 'undone';
  createdAt: string;
  createdBy: string | null;
  appliedAt: string | null;
  undoneAt: string | null;
  counts: Record<
    | 'total'
    | 'ok'
    | 'conflict'
    | 'lowPrice'
    | 'lowConflict'
    | 'unchanged'
    | 'refused'
    | 'applied'
    | 'skipped'
    | 'undone'
    | 'kept',
    number
  >;
};

const asResult = (
  status: 'refused' | 'unchanged',
  messages: string[],
): RowResult => ({
  status,
  lowPrice: false,
  messages,
  changes: {},
  newValues: {},
  seen: {},
});

/** Large imports are written 200 parts at a time. */
function inBatches<T>(items: T[]): T[][] {
  return Array.from({ length: Math.ceil(items.length / EXPORT_PAGE) }, (_, i) =>
    items.slice(i * EXPORT_PAGE, (i + 1) * EXPORT_PAGE),
  );
}

/** A field as text for the before and after view. */
function show(field: EnrichField, values: EnrichValues): string {
  if (field === 'specifics') return formatSpecifics(values.specifics);
  if (field === 'vehicles') {
    const lines = describeVehicles(values.vehicles).split('\n');
    return lines.length > 60
      ? `${lines.slice(0, 60).join('\n')}\n… and ${lines.length - 60} more`
      : lines.join('\n');
  }
  if (field === 'price') return values.price?.toFixed(2) ?? '';
  return values[field];
}

/** Runs `work` for each item, four at a time. */
async function each<T>(items: T[], work: (item: T) => Promise<void>) {
  const queue = [...items];
  const next = async (): Promise<void> => {
    for (let i = queue.shift(); i !== undefined; i = queue.shift())
      await work(i);
  };
  await Promise.all(Array.from({ length: 4 }, next));
}

/**
 * Export, import and undo of a store's own listing content. Everything is
 * written to `listing_store_overrides`, which publishing to that store reads,
 * so the PIM record and the other stores never change. Nothing here writes to
 * eBay; it only looks up categories.
 */
@Injectable()
export class StoreListEnrichService {
  private readonly logger = new Logger(StoreListEnrichService.name);
  /** eBay Motors categories already looked up; null when eBay has no such one. */
  private readonly categories = new Map<
    string,
    { name: string; leaf: boolean } | null
  >();

  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly prices: StoreListPricesService,
    private readonly taxonomy: EbayTaxonomyApiService,
    private readonly specifics: StoreListSpecificsService,
  ) {}

  // ─── The part as this store has it ───

  private async parts(
    store: StoreRow,
    by: { ids: string[] } | { skus: string[] },
  ): Promise<Part[]> {
    const ids = 'ids' in by;
    const rows = await this.db.query<PartRow[]>(
      `SELECT p.id, p.sku, i.live_status = 'live' AS live, i.price_set_against,
              COALESCE(l.title, p.title) AS title, p.title AS pim_title,
              COALESCE(l.description, p.description) AS description,
              COALESCE(l."categoryId", p.category_id) AS category, p.category_name,
              COALESCE(NULLIF(trim(l."cBrand"), ''), NULLIF(trim(l."manufacturerName"), ''), p.brand) AS brand,
              COALESCE(NULLIF(trim(l."cManufacturerPartNumber"), ''), p.mpn) AS mpn,
              COALESCE(NULLIF(trim(l."cType"), ''), p.part_type) AS part_type,
              COALESCE(NULLIF(trim(l."pUpc"), ''), p.upc) AS upc, l."cOeOemPartNumber" AS row_oem,
              p.oem_part_number, p.placement, p.condition_label, COALESCE(p.quantity, 0) AS quantity,
              p.image_urls, p.fitment_data, p.fitment_rows, p.vertical_attributes,
              ${ENRICH_FIELDS.map((f) => `o.${COLUMN[f].name} AS "o_${f}"`).join(', ')}
         FROM store_list_items i
         JOIN catalog_products p ON p.id = i.catalog_product_id
         ${sourceRowJoin('$3::text')}
         LEFT JOIN listing_records l ON l.id = src.id
         LEFT JOIN listing_store_overrides o
           ON o.catalog_product_id = p.id AND o.ebay_account_id = $4 AND o.marketplace_id = $5
        WHERE i.store_id = $1 AND p.sku IS NOT NULL
          AND ${ids ? 'p.id = ANY($2::uuid[])' : 'p.sku = ANY($2::text[])'}`,
      [
        store.storeId,
        ids ? by.ids : by.skus,
        marketplaceKeyForEbay(store.marketplaceId),
        store.accountId,
        store.marketplaceId,
      ],
    );
    const prices = await this.prices.pricesFor(
      store,
      rows.map((r) => r.id),
    );
    return rows.map((r) => {
      const own = <T>(f: EnrichField) => (r[`o_${f}`] ?? null) as T | null;
      const title = truncateEbayTitle(
        own<string>('title')?.trim() || r.title || r.pim_title || '',
      );
      const text = own<string>('description')?.trim() || r.description || '';
      const ownVehicles = own<Record<string, unknown>[]>('vehicles');
      const price = prices.get(r.id);
      return {
        id: r.id,
        sku: r.sku,
        live: r.live,
        values: {
          title,
          description: text
            ? buildEbayListingDescription({ description: text, title })
                .description
            : '',
          specifics: buildListingAspects({
            brand: r.brand,
            mpn: r.mpn,
            partType: r.part_type,
            upc: r.upc,
            oeOemPartNumber: r.row_oem,
            existing: {
              ...storedItemSpecifics(
                { verticalAttributes: r.vertical_attributes },
                store.marketplaceId,
              ),
              ...(own<Specifics>('specifics') ?? {}),
            },
          }),
          category: own<string>('category')?.trim() || r.category || '',
          conditionNote:
            own<string>('conditionNote')?.trim() ||
            r.condition_label?.trim() ||
            '',
          price: price?.storePrice ?? null,
          vehicles: (
            (ownVehicles?.length
              ? ownVehicles
              : selectPublishFitmentSource(r.fitment_data, r.fitment_rows, {
                  requireValidated: true,
                })) ?? []
          )
            .map((v) => parseFitmentEntry(v))
            .filter((v): v is NonNullable<typeof v> => v !== null),
        },
        raw: Object.fromEntries(
          ENRICH_FIELDS.map((f) => [f, own(f)]),
        ) as Part['raw'],
        pimPrice: price?.pimPrice ?? null,
        priceSetAgainst: r.price_set_against,
        ref: {
          pimTitle: r.pim_title ?? '',
          brand: r.brand,
          mpn: r.mpn,
          oemPartNumber: r.oem_part_number,
          partType: r.part_type,
          placement: r.placement,
          condition: r.condition_label,
          categoryName: r.category_name,
          quantity: r.quantity,
          photos: (r.image_urls ?? []).slice(0, PHOTOS_PER_PART),
        },
      };
    });
  }

  /** Stored photos are private in S3; the app serves them to the public. */
  private photoLink(url: string): string {
    const m = /^https?:\/\/[^/]*\.s3[^/]*\.amazonaws\.com\/(.+)$/.exec(url);
    return m ? `${pimImageBase()}${m[1]}` : url;
  }

  /** Which fields this store has its own value for, and its title when it has one. */
  async ownContent(
    store: StoreRow,
    productIds: string[],
  ): Promise<Map<string, { title: string | null; fields: EnrichField[] }>> {
    if (!store.accountId || !productIds.length) return new Map();
    const marks = ENRICH_FIELDS.filter((f) => f !== 'price').map(
      (f) => `CASE WHEN o.${COLUMN[f].name} IS NOT NULL THEN '${f}' END`,
    );
    const rows = await this.db.query<
      Array<{ id: string; title: string | null; fields: EnrichField[] }>
    >(
      `SELECT o.catalog_product_id AS id, NULLIF(trim(o.title_override), '') AS title,
              array_remove(ARRAY[${marks.join(', ')}], NULL) AS fields
         FROM listing_store_overrides o
        WHERE o.ebay_account_id = $1 AND o.marketplace_id = $2 AND o.catalog_product_id = ANY($3::uuid[])`,
      [store.accountId, store.marketplaceId, productIds],
    );
    return new Map(
      rows
        .filter((r) => r.fields.length)
        .map((r) => [r.id, { title: r.title, fields: r.fields }]),
    );
  }

  /**
   * One part of the list for a design preview: the one that matches, else the
   * newest with photos.
   */
  async sample(store: StoreRow, search?: string) {
    const text = search?.trim();
    const [row] = await this.db.query<Array<{ id: string }>>(
      `SELECT p.id FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
        WHERE i.store_id = $1 AND p.sku IS NOT NULL
          AND ($2::text IS NULL OR p.sku ILIKE $2 OR p.title ILIKE $2 OR p.mpn ILIKE $2)
        ORDER BY (p.sku = $3) DESC, (cardinality(p.image_urls) > 0) DESC NULLS LAST, i.created_at DESC, i.id LIMIT 1`,
      [
        store.storeId,
        text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null,
        text ?? '',
      ],
    );
    if (!row) return null;
    const [part] = await this.parts(store, { ids: [row.id] });
    return {
      sku: part.sku,
      title: part.values.title,
      description: part.values.description,
      condition: part.values.conditionNote,
      specifics: part.values.specifics,
      vehicles: groupVehicles(part.values.vehicles),
      photos: part.ref.photos.map((u) => this.photoLink(u)),
    };
  }

  // ─── Export ───

  async export(user: User, storeId: string, dto: ExportPartsDto) {
    const store = await this.lists.resolveStore(
      user,
      dto.organizationId,
      storeId,
      'view',
    );
    const chosen = dto.catalogProductIds
      ? { ids: dto.catalogProductIds, total: dto.catalogProductIds.length }
      : await this.lists.matching(
          user,
          store,
          dto,
          EXPORT_PAGE,
          dto.offset ?? 0,
        );
    const parts = new Map(
      (await this.parts(store, { ids: chosen.ids })).map((p) => [p.id, p]),
    );
    const list = chosen.ids.flatMap((id) => parts.get(id) ?? []);
    const { known: wanted, waiting } = await this.specifics.wanted(
      list.map((p) => p.values.category),
    );
    return {
      total: chosen.total,
      pageSize: EXPORT_PAGE,
      /** Categories whose specifics eBay has not told us yet. */
      specificsWaiting: waiting,
      rows: list.map((p) => ({
        catalogProductId: p.id,
        sku: p.sku,
        version: versionCode(p.id, storeId, p.values),
        live: p.live,
        ...p.ref,
        photos: p.ref.photos.map((u) => this.photoLink(u)),
        pimPrice: p.pimPrice,
        title: p.values.title,
        description: p.values.description,
        specifics: formatSpecifics(p.values.specifics),
        category: p.values.category,
        conditionNote: p.values.conditionNote,
        price: p.values.price,
        vehicles: groupVehicles(p.values.vehicles),
        requiredSpecifics: wanted.get(p.values.category)?.required ?? [],
        recommendedSpecifics: wanted.get(p.values.category)?.recommended ?? [],
      })),
    };
  }

  // ─── Import: preview ───

  /**
   * Checks rows of a filled-in file and keeps the result as a preview. A large
   * file comes in several calls; the later ones carry the first one's id.
   */
  async preview(
    user: User,
    storeId: string,
    dto: PreviewImportDto,
  ): Promise<ImportSummary> {
    const store = await this.openForImport(user, dto.organizationId, storeId);
    const importId = dto.importId ?? (await this.newImport(user, dto, storeId));
    await this.find(storeId, importId, 'preview');
    const [{ n }] = await this.db.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM store_list_import_rows WHERE import_id = $1`,
      [importId],
    );
    if (n + dto.rows.length > MAX_IMPORT_ROWS)
      throw new BadRequestException(
        `One import can hold ${MAX_IMPORT_ROWS.toLocaleString('en-US')} parts. Split the file.`,
      );

    const rows = dto.rows.map((r) => ({ ...r, sku: r.sku.trim() }));
    const parts = new Map(
      (await this.parts(store, { skus: rows.map((r) => r.sku) })).map((p) => [
        p.sku,
        p,
      ]),
    );
    const already = new Set(
      (
        await this.db.query<Array<{ id: string }>>(
          `SELECT catalog_product_id AS id FROM store_list_import_rows WHERE import_id = $1 AND status <> 'refused'`,
          [importId],
        )
      ).map((r) => r.id),
    );
    const vehicles = await this.checkVehicles(rows);
    await this.lookUpCategories(rows.map((r) => r.category?.trim() ?? ''));

    const checked = rows.map((row) => {
      const part = parts.get(row.sku);
      const result = !part
        ? asResult('refused', ["This SKU is not in this store's list"])
        : already.has(part.id)
          ? asResult('refused', [
              'This SKU is in here more than once; only its first row counts',
            ])
          : this.checkRow(store, part, row, vehicles.get(row));
      if (part && result.status !== 'refused') already.add(part.id);
      return {
        row_no: row.row,
        sku: row.sku,
        product: part?.id ?? null,
        status: result.status,
        low: result.lowPrice,
        messages: result.messages,
        changes: result.changes,
        new_values: result.newValues,
        seen: result.seen,
      };
    });
    await this.db.query(
      `INSERT INTO store_list_import_rows
              (import_id, row_no, sku, catalog_product_id, status, low_price, messages, changes, new_values, seen)
       SELECT $1, x.row_no, x.sku, x.product, x.status, x.low, x.messages, x.changes, x.new_values, x.seen
         FROM jsonb_to_recordset($2::jsonb)
              AS x(row_no int, sku text, product uuid, status text, low boolean, messages jsonb, changes jsonb, new_values jsonb, seen jsonb)`,
      [importId, JSON.stringify(checked)],
    );
    return this.summary(importId);
  }

  private async openForImport(user: User, org: string, storeId: string) {
    const store = await this.lists.resolveStore(user, org, storeId, 'operate');
    if (!store.accountId)
      throw new BadRequestException(
        'This store has no eBay account. Connect it before importing.',
      );
    return store;
  }

  private async newImport(
    user: User,
    dto: PreviewImportDto,
    storeId: string,
  ): Promise<string> {
    // Previews nobody saved are only in the way after a week.
    await this.db.query(
      `DELETE FROM store_list_imports WHERE store_id = $1 AND status = 'preview' AND created_at < now() - interval '7 days'`,
      [storeId],
    );
    const [row] = await this.db.query<Array<{ id: string }>>(
      `INSERT INTO store_list_imports (organization_id, store_id, file_name, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [dto.organizationId, storeId, dto.fileName, user.id],
    );
    return row.id;
  }

  /** What one row would change, or why it can't be used. */
  private checkRow(
    store: StoreRow,
    part: Part,
    row: ImportRowDto,
    vehicles: VehicleCheck | undefined,
  ): RowResult {
    const problems: string[] = [];
    const notes: string[] = [];
    const next: Partial<EnrichValues> = {};
    const write: Raw = {};

    const version = row.version?.trim() ? readVersion(row.version) : null;
    if (row.version?.trim() && !version)
      problems.push('The Version code was changed. Export the part again');
    if (version && !isTagOf(version.product, part.id))
      problems.push('The SKU and the Version code belong to different parts');
    if (version && !isTagOf(version.store, store.storeId))
      problems.push(
        "This row was exported from another store's list. To use it here anyway, empty its Version cell",
      );
    if (!row.version?.trim())
      notes.push(
        'No Version code, so changes made after the export cannot be noticed',
      );

    const take = <F extends EnrichField>(
      field: F,
      raw: string | undefined,
      read: (text: string) => { value: EnrichValues[F] } | { error: string },
      stored: (value: EnrichValues[F]) => unknown = (v) => v,
    ) => {
      const text = raw?.trim();
      if (!text) return;
      if (text === CLEAR) {
        if (part.raw[field] != null) write[field] = null;
        return;
      }
      const result = read(text);
      if ('error' in result) {
        problems.push(result.error);
        return;
      }
      const after = { ...part.values, [field]: result.value };
      if (fieldHash(field, after) === fieldHash(field, part.values)) return;
      Object.assign(next, { [field]: result.value });
      write[field] = stored(result.value);
    };

    take('title', row.title, readTitle);
    take('description', row.description, (t) =>
      readDescription(t, EBAY_OFFER_DESCRIPTION_MAX_LENGTH),
    );
    take(
      'specifics',
      row.specifics,
      (t) => {
        const read = readSpecifics(t, part.values.specifics);
        return 'error' in read
          ? read
          : { value: mergeSpecifics(part.values.specifics, read.value) };
      },
      // Only what differs from the PIM becomes the store's own.
      (merged) => ({
        ...((part.raw.specifics as Specifics | null) ?? {}),
        ...Object.fromEntries(
          Object.entries(merged).filter(
            ([name, v]) =>
              JSON.stringify(part.values.specifics[name]) !== JSON.stringify(v),
          ),
        ),
      }),
    );
    take('category', row.category, (t) => this.readCategory(t));
    take('conditionNote', row.conditionNote, readConditionNote);
    take('price', row.price, readPrice);

    if (row.clearVehicles) {
      if (part.raw.vehicles != null) write.vehicles = null;
    } else if (vehicles) {
      problems.push(...vehicles.problems);
      if (!vehicles.valid.length && !vehicles.problems.length)
        problems.push("None of the new vehicles is in eBay's vehicle list");
      else if (vehicles.unknown.length)
        notes.push(
          `Left out, not in eBay's vehicle list: ${vehicles.unknown.slice(0, 5).join('; ')}${vehicles.unknown.length > 5 ? ` and ${vehicles.unknown.length - 5} more` : ''}`,
        );
      if (vehicles.changed)
        notes.push(
          `${vehicles.changed} vehicle(s) kept without a trim or engine that eBay does not list`,
        );
      const after = { ...part.values, vehicles: vehicles.valid };
      if (
        vehicles.valid.length &&
        fieldHash('vehicles', after) !== fieldHash('vehicles', part.values)
      ) {
        next.vehicles = vehicles.valid;
        write.vehicles = vehicles.valid.map((v) =>
          serializeValidatedFitmentRow(v, 'valid', { Source: 'store_import' }),
        );
      }
    }

    if (problems.length) return asResult('refused', problems);
    const fields = ENRICH_FIELDS.filter((f) => f in write);
    if (!fields.length) return asResult('unchanged', notes);

    if (next.category)
      notes.push(
        `Category ${next.category} is ${this.categories.get(next.category)?.name}`,
      );
    if (part.live)
      notes.push(
        'Live on eBay: the listing keeps its text until it is published again',
      );
    const invented = unknownPartNumbers(
      [next.title, next.description, row.specifics, next.conditionNote]
        .filter(Boolean)
        .join(' '),
      [
        part.sku,
        part.ref.mpn ?? '',
        part.ref.oemPartNumber ?? '',
        part.ref.pimTitle,
        part.values.title,
        part.values.description,
        formatSpecifics(part.values.specifics),
        part.values.conditionNote,
      ],
    );
    if (invented.length)
      notes.unshift(
        `Check this number, it is not on the part's record: ${invented.slice(0, 5).join(', ')}`,
      );
    const moved = version
      ? fields.filter((f) => version.hash(f) !== fieldHash(f, part.values))
      : [];
    if (moved.length)
      notes.unshift(
        `Changed in Omni Core after the export: ${moved.map((f) => LABEL[f]).join(', ')}`,
      );
    return {
      status: moved.length ? 'conflict' : 'ok',
      lowPrice:
        next.price != null &&
        part.pimPrice != null &&
        next.price < part.pimPrice * LOW_PRICE_RATIO,
      messages: notes,
      changes: Object.fromEntries(
        fields.map((f) => [
          f,
          {
            before: show(f, part.values),
            after:
              write[f] == null ? null : show(f, { ...part.values, ...next }),
          },
        ]),
      ),
      newValues: write,
      seen: Object.fromEntries(
        fields.map((f) => [f, fieldHash(f, part.values)]),
      ),
    };
  }

  // ─── Categories and vehicles ───

  private readCategory(id: string): { value: string } | { error: string } {
    if (!/^\d{1,10}$/.test(id))
      return { error: `"${id.slice(0, 40)}" is not an eBay category number` };
    const known = this.categories.get(id);
    if (known === undefined)
      return {
        error: `Category ${id} could not be checked with eBay. Try again later`,
      };
    if (!known)
      return { error: `Category ${id} is not an eBay Motors category` };
    if (!known.leaf)
      return {
        error: `Category ${id} (${known.name}) has categories below it. Choose one of those`,
      };
    return { value: id };
  }

  /** Fills `categories` for the new category numbers in a file. */
  private async lookUpCategories(ids: string[]): Promise<void> {
    const tree = EbayTaxonomyApiService.EBAY_MOTORS_TREE_ID;
    const todo = [...new Set(ids)].filter(
      (id) => /^\d{1,10}$/.test(id) && !this.categories.has(id),
    );
    if (!todo.length) return;
    const stored = await this.db.query<Array<{ id: string; name: string }>>(
      `SELECT ebay_category_id AS id, category_name AS name FROM ebay_categories
        WHERE tree_id = $1 AND is_leaf AND ebay_category_id = ANY($2::text[])`,
      [tree, todo],
    );
    for (const c of stored)
      this.categories.set(c.id, { name: c.name, leaf: true });
    await each(
      todo.filter((id) => !this.categories.has(id)),
      async (id) => {
        try {
          const node = (await this.taxonomy.getCategorySubtree(id, tree))
            .categorySubtreeNode;
          this.categories.set(id, {
            name: node.category.categoryName,
            leaf: node.leafCategoryTreeNode === true,
          });
        } catch (err) {
          const status = (err as { response?: { status?: number } }).response
            ?.status;
          // Only a clear "no such category" is remembered.
          if (status === 400 || status === 404) this.categories.set(id, null);
          else
            this.logger.warn(
              `Category ${id} not checked: ${(err as Error).message}`,
            );
        }
      },
    );
  }

  /** Checks new vehicles against eBay's US vehicle list, the one publishing uses. */
  private async checkVehicles(
    rows: ImportRowDto[],
  ): Promise<Map<ImportRowDto, VehicleCheck>> {
    const out = new Map<ImportRowDto, VehicleCheck>();
    const wanted = new Map<string, Vehicle>();
    const expanded = new Map<ImportRowDto, Vehicle[]>();
    const key = (v: { make: string; model: string; year: string | number }) =>
      `${v.make}|${v.model}|${v.year}`.toLowerCase();
    for (const row of rows) {
      if (!row.vehicles?.length) continue;
      const check: VehicleCheck = {
        valid: [],
        unknown: [],
        changed: 0,
        problems: [],
      };
      out.set(row, check);
      const all: Vehicle[] = [];
      for (const v of row.vehicles) {
        const years = readYears(v.year);
        const make = v.make.trim();
        const model = v.model.trim();
        if (!years || !make || !model) {
          check.problems.push(
            `Vehicle "${[v.year, make, model].join(' ').trim()}" needs a year (2010 or 2010-2015), a make and a model`,
          );
          if (check.problems.length >= 5) break;
        } else all.push(...years.map((year) => ({ ...v, make, model, year })));
      }
      if (all.length > MAX_VEHICLES)
        check.problems.push(
          `${all.length} vehicles; eBay allows ${MAX_VEHICLES} on one listing`,
        );
      if (check.problems.length) continue;
      expanded.set(row, all);
      for (const v of all) wanted.set(key(v), v);
    }
    if (!wanted.size) return out;

    const list = [...wanted.values()];
    const entries = await this.db.query<
      Array<{
        make: string;
        model: string;
        year: number;
        trims: string[];
        engines: string[];
      }>
    >(
      `SELECT e.make, e.model, e.year,
              array_remove(array_agg(DISTINCT e.trim), NULL) AS trims,
              array_remove(array_agg(DISTINCT e.engine), NULL) AS engines
         FROM unnest($1::text[], $2::text[], $3::int[]) AS x(make, model, year)
         JOIN ebay_mvl_releases r ON r.marketplace = 'US' AND r.status = 'active'
         JOIN ebay_mvl_entries e ON e.release_id = r.id AND lower(e.make) = x.make
                                AND lower(e.model) = x.model AND e.year = x.year
        GROUP BY e.make, e.model, e.year`,
      [
        list.map((v) => v.make.toLowerCase()),
        list.map((v) => v.model.toLowerCase()),
        list.map((v) => Number(v.year)),
      ],
    );
    const known = new Map(entries.map((e) => [key(e), e]));
    const pick = (values: string[], value: string | undefined) =>
      value?.trim()
        ? values.find((x) => x.toLowerCase() === value.trim().toLowerCase())
        : undefined;
    for (const [row, all] of expanded) {
      const check = out.get(row)!;
      const unknown: Vehicle[] = [];
      const seen = new Set<string>();
      for (const v of all) {
        const entry = known.get(key(v));
        if (!entry) {
          unknown.push(v);
          continue;
        }
        const trim = pick(entry.trims, v.trim);
        const engine = pick(entry.engines, v.engine);
        if ((v.trim?.trim() && !trim) || (v.engine?.trim() && !engine))
          check.changed += 1;
        const id = JSON.stringify([key(v), trim, engine]);
        if (seen.has(id)) continue;
        seen.add(id);
        check.valid.push({
          year: v.year,
          make: entry.make,
          model: entry.model,
          ...(trim ? { trim } : {}),
          ...(engine ? { engine } : {}),
          ...(v.notes?.trim() ? { notes: v.notes.trim() } : {}),
        });
      }
      if (unknown.length) check.unknown = describeVehicles(unknown).split('\n');
    }
    return out;
  }

  // ─── Import: look, save, undo ───

  private async find(
    storeId: string,
    importId: string,
    status?: ImportSummary['status'],
  ): Promise<void> {
    const [row] = await this.db.query<Array<{ status: string }>>(
      `SELECT status FROM store_list_imports WHERE id = $1 AND store_id = $2`,
      [importId, storeId],
    );
    if (!row) throw new NotFoundException('Import was not found');
    if (status && row.status !== status) throw new ConflictException(DONE);
  }

  private async summary(importId: string): Promise<ImportSummary> {
    const [row] = await this.summaries('m.id = $1', [importId]);
    return row;
  }

  private summaries(where: string, params: unknown[]) {
    const count = (name: string, filter: string) =>
      `'${name}', (count(*) FILTER (WHERE ${filter}))::int`;
    return this.db.query<ImportSummary[]>(
      `SELECT m.id, m.file_name AS "fileName", m.status, m.created_at AS "createdAt",
              COALESCE(NULLIF(trim(u.name), ''), u.email) AS "createdBy",
              m.applied_at AS "appliedAt", m.undone_at AS "undoneAt", c.counts
         FROM store_list_imports m
         LEFT JOIN users u ON u.id = m.created_by
         CROSS JOIN LATERAL (
           SELECT json_build_object(
                    ${[
                      count('total', 'true'),
                      count('ok', `r.status = 'ok'`),
                      count('conflict', `r.status = 'conflict'`),
                      count('lowPrice', 'r.low_price'),
                      count(
                        'lowConflict',
                        `r.low_price AND r.status = 'conflict'`,
                      ),
                      count('unchanged', `r.status = 'unchanged'`),
                      count('refused', `r.status = 'refused'`),
                      count(
                        'applied',
                        `r.outcome IN ('applied', 'undone', 'kept')`,
                      ),
                      count(
                        'skipped',
                        `r.outcome = 'skipped' AND r.status IN ('ok', 'conflict')`,
                      ),
                      count('undone', `r.outcome = 'undone'`),
                      count('kept', `r.outcome = 'kept'`),
                    ].join(', ')}) AS counts
             FROM store_list_import_rows r WHERE r.import_id = m.id) c
        WHERE ${where}
        ORDER BY m.created_at DESC
        LIMIT 20`,
      params,
    );
  }

  /** The store's latest saved imports. */
  async imports(user: User, org: string, storeId: string) {
    await this.lists.resolveStore(user, org, storeId, 'view');
    return {
      imports: await this.summaries(
        `m.store_id = $1 AND m.status <> 'preview'`,
        [storeId],
      ),
    };
  }

  /** One import's parts with their old and new values, 50 at a time. */
  async rows(
    user: User,
    storeId: string,
    importId: string,
    query: ImportRowsQueryDto,
  ) {
    await this.lists.resolveStore(user, query.organizationId, storeId, 'view');
    await this.find(storeId, importId);
    const params: unknown[] = [importId, query.status ?? null];
    const from = `FROM store_list_import_rows r LEFT JOIN catalog_products p ON p.id = r.catalog_product_id
                 WHERE r.import_id = $1 AND ($2::text IS NULL OR r.status = $2)`;
    const [rows, [{ total }], info] = await Promise.all([
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT r.id, r.row_no AS "row", r.sku, r.status, r.low_price AS "lowPrice", r.messages, r.changes, r.outcome, p.title
           ${from} ORDER BY r.row_no, r.id LIMIT ${IMPORT_PAGE} OFFSET $3`,
        [...params, query.offset ?? 0],
      ),
      this.db.query<Array<{ total: number }>>(
        `SELECT count(*)::int AS total ${from}`,
        params,
      ),
      this.summary(importId),
    ]);
    return { import: info, rows, total, pageSize: IMPORT_PAGE };
  }

  /** Saves a preview to this store's own version of the parts. */
  async apply(
    user: User,
    storeId: string,
    importId: string,
    dto: ApplyImportDto,
  ): Promise<ImportSummary> {
    const store = await this.openForImport(user, dto.organizationId, storeId);
    await this.find(storeId, importId, 'preview');
    const rows = await this.db.query<
      Array<{
        id: string;
        product: string;
        status: string;
        low: boolean;
        new_values: Raw;
        seen: Record<string, string>;
      }>
    >(
      `SELECT id, catalog_product_id AS product, status, low_price AS low, new_values, seen
         FROM store_list_import_rows WHERE import_id = $1 AND status IN ('ok', 'conflict') ORDER BY row_no`,
      [importId],
    );
    const leftOut = new Set(dto.leaveOut ?? []);
    const wanted = rows.filter(
      (r) =>
        !leftOut.has(r.id) &&
        (r.status === 'ok' || dto.includeConflicts) &&
        (!r.low || dto.confirmLow),
    );
    const parts = new Map<string, Part>();
    for (const batch of inBatches(wanted))
      for (const p of await this.parts(store, {
        ids: batch.map((r) => r.product),
      }))
        parts.set(p.id, p);

    const applied: string[] = [];
    await this.db.transaction(async (m) => {
      const claimed = await updateReturning(
        m,
        `UPDATE store_list_imports SET status = 'applied', applied_by = $2, applied_at = now()
          WHERE id = $1 AND status = 'preview' RETURNING id`,
        [importId, user.id],
      );
      if (!claimed.length) throw new ConflictException(DONE);
      const ready = wanted.flatMap((r) => {
        const part = parts.get(r.product);
        const fields = ENRICH_FIELDS.filter((f) => f in r.new_values);
        // Removed from the list, or edited since the preview was shown.
        return part &&
          fields.every((f) => fieldHash(f, part.values) === r.seen[f])
          ? [{ id: r.id, part, fields, values: r.new_values }]
          : [];
      });
      for (const batch of inBatches(ready)) {
        await this.write(m, store, batch);
        await this.setAgainst(
          m,
          storeId,
          batch
            .filter((r) => r.fields.includes('price'))
            .map((r) => ({
              product: r.part.id,
              pim: r.values.price == null ? null : r.part.pimPrice,
            })),
        );
        await m.query(
          `UPDATE store_list_import_rows r SET outcome = 'applied', previous = x.previous
             FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, previous jsonb) WHERE r.id = x.id`,
          [
            JSON.stringify(
              batch.map(({ id, part, fields }) => ({
                id,
                previous: {
                  values: Object.fromEntries(
                    fields.map((f) => [f, part.raw[f]]),
                  ),
                  priceSetAgainst: part.priceSetAgainst,
                  live: part.live,
                },
              })),
            ),
          ],
        );
        applied.push(...batch.map((r) => r.part.id));
      }
      await m.query(
        `UPDATE store_list_import_rows SET outcome = 'skipped' WHERE import_id = $1 AND outcome IS NULL`,
        [importId],
      );
      await this.recheck(m, storeId, applied);
    });
    if (applied.length)
      await this.lists.event(
        dto.organizationId,
        storeId,
        user.id,
        'import',
        applied,
        { importId },
      );
    return this.summary(importId);
  }

  /**
   * Puts back what each part had. A part published since, or a value edited
   * since, is left as it is and counted as kept.
   */
  async undo(
    user: User,
    org: string,
    storeId: string,
    importId: string,
  ): Promise<ImportSummary> {
    const store = await this.openForImport(user, org, storeId);
    await this.find(storeId, importId, 'applied');
    const undone: string[] = [];
    await this.db.transaction(async (m) => {
      const [claimed] = await updateReturning<{ applied_at: Date }>(
        m,
        `UPDATE store_list_imports SET status = 'undone', undone_by = $2, undone_at = now()
          WHERE id = $1 AND status = 'applied' RETURNING applied_at`,
        [importId, user.id],
      );
      if (!claimed) throw new ConflictException(DONE);
      const rows = await m.query<
        Array<{
          id: string;
          product: string;
          new_values: Raw;
          previous: { values: Raw; priceSetAgainst: string | null };
          published: boolean;
        }>
      >(
        `SELECT r.id, r.catalog_product_id AS product, r.new_values, r.previous,
                COALESCE(i.publish_status = 'queued' OR i.publish_at > $2
                         OR (i.live_status = 'live' AND NOT (r.previous->>'live')::boolean), false) AS published
           FROM store_list_import_rows r
           LEFT JOIN store_list_items i ON i.store_id = $3 AND i.catalog_product_id = r.catalog_product_id
          WHERE r.import_id = $1 AND r.outcome = 'applied'`,
        [importId, claimed.applied_at, storeId],
      );
      const kept = new Set(rows.filter((r) => r.published).map((r) => r.id));
      const open = rows.filter((r) => !r.published);
      for (const batch of inBatches(open))
        for (const f of ENRICH_FIELDS) {
          const due = batch.filter((r) => f in r.previous.values);
          if (!due.length) continue;
          const { name, type } = COLUMN[f];
          const done = new Set(
            (
              await updateReturning<{ id: string }>(
                m,
                `UPDATE listing_store_overrides o SET ${name} = x.before, updated_at = now()
                   FROM jsonb_to_recordset($3::jsonb) AS x(product uuid, before ${type}, after ${type})
                  WHERE o.catalog_product_id = x.product AND o.ebay_account_id = $1 AND o.marketplace_id = $2
                    AND o.${name} IS NOT DISTINCT FROM x.after
                  RETURNING o.catalog_product_id AS id`,
                [
                  store.accountId,
                  store.marketplaceId,
                  JSON.stringify(
                    due.map((r) => ({
                      product: r.product,
                      before: r.previous.values[f],
                      after: r.new_values[f],
                    })),
                  ),
                ],
              )
            ).map((r) => r.id),
          );
          for (const r of due) if (!done.has(r.product)) kept.add(r.id);
          if (f === 'price')
            await this.setAgainst(
              m,
              storeId,
              due
                .filter((r) => done.has(r.product))
                .map((r) => ({
                  product: r.product,
                  pim: r.previous.priceSetAgainst,
                })),
            );
        }
      await m.query(
        `UPDATE store_list_import_rows SET outcome = CASE WHEN id = ANY($2::uuid[]) THEN 'kept' ELSE 'undone' END
          WHERE import_id = $1 AND outcome = 'applied'`,
        [importId, [...kept]],
      );
      undone.push(...open.map((r) => r.product));
      await this.recheck(m, storeId, undone);
    });
    if (undone.length)
      await this.lists.event(org, storeId, user.id, 'import_undo', undone, {
        importId,
      });
    return this.summary(importId);
  }

  /** One statement per set of changed fields; other fields stay untouched. */
  private async write(
    m: EntityManager,
    store: StoreRow,
    rows: Array<{ part: Part; fields: EnrichField[]; values: Raw }>,
  ): Promise<void> {
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = r.fields.join();
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    for (const group of groups.values()) {
      const cols = group[0].fields.map((f) => ({ f, ...COLUMN[f] }));
      await m.query(
        `INSERT INTO listing_store_overrides (catalog_product_id, ebay_account_id, marketplace_id, ${cols.map((c) => c.name).join(', ')})
         SELECT x.product, $1, $2, ${cols.map((c) => `x."${c.f}"`).join(', ')}
           FROM jsonb_to_recordset($3::jsonb) AS x(product uuid, ${cols.map((c) => `"${c.f}" ${c.type}`).join(', ')})
         ON CONFLICT (catalog_product_id, ebay_account_id, marketplace_id)
         DO UPDATE SET ${cols.map((c) => `${c.name} = EXCLUDED.${c.name}`).join(', ')}, updated_at = now()`,
        [
          store.accountId,
          store.marketplaceId,
          JSON.stringify(
            group.map((r) => ({ product: r.part.id, ...r.values })),
          ),
        ],
      );
    }
  }

  /** The PIM price a typed store price was set against (release 2). */
  private async setAgainst(
    m: EntityManager,
    storeId: string,
    rows: Array<{ product: string; pim: number | string | null }>,
  ): Promise<void> {
    if (!rows.length) return;
    await m.query(
      `UPDATE store_list_items i SET price_set_against = x.pim
         FROM jsonb_to_recordset($2::jsonb) AS x(product uuid, pim numeric)
        WHERE i.store_id = $1 AND i.catalog_product_id = x.product`,
      [storeId, JSON.stringify(rows)],
    );
  }

  /** An earlier check or failed publish says nothing about the new content. */
  private async recheck(
    m: EntityManager,
    storeId: string,
    productIds: string[],
  ): Promise<void> {
    if (!productIds.length) return;
    await m.query(
      `UPDATE store_list_items
          SET check_status = NULL, check_errors = NULL, checked_at = NULL,
              publish_error = CASE WHEN publish_status = 'failed' THEN NULL ELSE publish_error END,
              publish_status = CASE WHEN publish_status = 'failed' THEN 'none' ELSE publish_status END
        WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[])`,
      [storeId, productIds],
    );
  }
}
