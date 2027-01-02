/**
 * The "Download pipeline sheet" button of Image Drive: a GridX upload sheet with
 * everything the photos, Claude and eBay tell about each item. A person checks
 * it, changes what is wrong and uploads it in the pipeline.
 */
import { DRIVE_SHEET_NOTICE } from '../ingestion/pipeline-gridx-format.js';
import { rowPartNumber, type PhotoFacts } from './photo-facts.js';
import type { LastUsed } from './folder-stickers.service.js';
import { HOUSE_PRICE, anySamePart, composeTitle, partKey, samePart, yearRange, type PhotoItem } from './photo-listings.rules.js';
import { NO_STICKER, draftItem, draftOf, parseVehicleText, vehicleText, type SheetDraft } from './sheet-draft.js';
import { aboutThePart, numberKey } from './sheet.js';

/**
 * The order the owner set (2026-12-31); public/pipeline-gridx-sample.xlsx follows
 * it. The pipeline takes the first heading that contains the name it looks for,
 * so "Part Number", "Price", "Description" and "Vehicle Make" stay before the
 * longer names that contain them. "Drive Folder" onwards are for the reader.
 */
export const DRIVE_SHEET_HEADERS = [
  'SKU',
  'Part Number',
  'Price',
  'Quantity',
  'Vehicle Make',
  'Brand',
  'Title',
  'Weight Major',
  'Description',
  'Part Name',
  'Position',
  'Image URLs',
  'Check',
  'Condition',
  'Fits Vehicles',
  'Other Part Numbers',
  'Color',
  'Material',
  'Country of Origin',
  'Features',
  'eBay Category',
  'eBay Category ID',
  'eBay Prices',
  'Listing Description',
  'Drive Folder',
  'Filled From',
  'Already Listed',
  'Exported Before',
  'Status',
] as const;

const WIDTHS: Partial<Record<(typeof DRIVE_SHEET_HEADERS)[number], number>> = {
  Price: 9, Quantity: 9, Description: 46, 'Image URLs': 18, SKU: 13, Check: 46, Title: 60,
  'Part Name': 26, Condition: 10, 'Fits Vehicles': 46, 'Other Part Numbers': 24, Features: 30,
  'eBay Category': 28, 'eBay Prices': 28, 'Listing Description': 60, 'Filled From': 40,
  'Already Listed': 22, 'Exported Before': 30,
};

const CONDITION_WORDS = { used: 'Used', new: 'New', for_parts: 'For parts' } as const;

/** What the catalogue has under a SKU. */
export interface SheetProduct {
  sku: string;
  title: string | null;
  mpn: string | null;
  oem: string | null;
  price: number | null;
  quantity: number | null;
  categoryId: string | null;
  categoryName: string | null;
  listed: boolean;
}

export interface DriveSheetFolder {
  id: string;
  name: string;
  partNumber: string;
  /** Read from the stickers in its photos. */
  stickerSkus: string[];
  /** Catalogue SKUs with this part number: usually an older unit, not this one. */
  catalogueSkus: string[];
  /** It has photos nobody read yet. */
  unread: boolean;
  /** Where photo processing stands. */
  status: string;
  /** From photos and eBay. */
  drafts: Array<Omit<SheetDraft, 'market'>>;
  /** From photos only: eBay was not asked yet. */
  facts: Array<PhotoFacts & { skuNote?: string }>;
  /** Items of folders that already became listings. */
  items: PhotoItem[];
}

type Cells = Partial<Record<(typeof DRIVE_SHEET_HEADERS)[number], string>>;

/** Where an unclear sticker's possible SKUs are already in use. */
export interface UsedSku {
  sku: string;
  /** Folders whose stickers clearly say it. */
  folderIds: string[];
  /** The part numbers it has in the catalogue. */
  numbers: string[];
}

export interface DriveSheetRow {
  /** More than one when the photos of an item are in several folders. */
  folderIds: string[];
  cells: Cells;
  /** The same row without what a person wrote in an earlier upload. */
  machine: Cells;
  /** The sticker with this SKU also carries this part number. */
  sure: boolean;
}

/**
 * The folder as the days asked for show it: only items photographed then, with
 * only those photos. Rows on record are kept, so nothing is read twice.
 */
export function onlyDays(folder: DriveSheetFolder, dayPhotos: string[]): DriveSheetFolder {
  const days = new Set(dayPhotos);
  const seen = <T extends { photoIds: string[] }>(one: T): T => ({
    ...one,
    photoIds: one.photoIds.filter((id) => days.has(id)),
  });
  const facts = folder.facts.filter((fact) => seen(fact).photoIds.length);
  // A listing made earlier from the same photos, under a SKU that was misread.
  const reread = (item: PhotoItem) =>
    facts.some((f) => f.skuFromCode && f.sku !== item.sku && item.photoIds.some((id) => f.photoIds.includes(id))) &&
    !facts.some((f) => f.sku === item.sku);
  const items = folder.items
    .map(seen)
    .filter((item) => item.photoIds.length && !reread(item));
  return {
    ...folder,
    facts: facts.map(seen),
    drafts: facts.flatMap((fact) => {
      const draft = draftOf(fact, folder.drafts);
      return draft ? [{ ...draft, item: seen(draft.item) }] : [];
    }),
    items,
    stickerSkus: [
      ...new Set([...folder.stickerSkus, ...[...facts, ...items].flatMap((one) => one.sku ?? [])]),
    ],
  };
}

/** Stickers are numbered in the order parts come in, so a day's SKUs lie side by side. */
const RUN_GAP = 3;

/**
 * An unclear sticker gets its SKU when only one of the possible ones is left and
 * it fills a gap between the clear SKUs of these days. Else the row says what it
 * may be. The catalogue is not asked: the sheet is what corrects it.
 */
export function settleSkus(folders: DriveSheetFolder[], used: UsedSku[] = []): DriveSheetFolder[] {
  const usedBy = new Map(used.map((one) => [one.sku, one]));
  const clear = new Set(folders.flatMap((f) => [...f.stickerSkus, ...f.facts.flatMap((x) => x.sku ?? [])]));
  const inRun = (sku: string) => {
    const [prefix, digits] = sku.split('-');
    const beside = (step: number) =>
      clear.has(`${prefix}-${String(Number(digits) + step).padStart(digits.length, '0')}`);
    const steps = Array.from({ length: RUN_GAP }, (_, i) => i + 1);
    return steps.some((n) => beside(-n)) && steps.some((n) => beside(n));
  };
  const pick = (folder: DriveSheetFolder, fact: PhotoFacts): { sku: string; why: string } | null => {
    const options = fact.sku ? [] : (fact.skuOptions ?? []);
    const numbers = [folder.partNumber, fact.stickerNumber, fact.markedNumber];
    const possible = options.flatMap((sku) => {
      const other = usedBy.get(sku);
      if (clear.has(sku) || other?.folderIds.length) return [];
      // In use for another part: then this reading is the unlikely one.
      if (other?.numbers.length && !anySamePart(other.numbers, numbers)) return [];
      return [{ sku, why: inRun(sku) ? 'it is the free number in the SKUs of these days' : '' }];
    });
    return possible.length === 1 && possible[0].why ? possible[0] : null;
  };
  const picks = new Map(
    folders.flatMap((folder) => folder.facts.map((fact) => [fact, pick(folder, fact)] as const)),
  );
  const count = (sku: string) => [...picks.values()].filter((p) => p?.sku === sku).length;
  return folders.map((folder) => ({
    ...folder,
    facts: folder.facts.map((fact) => {
      if (fact.sku || !fact.skuOptions?.length) return fact;
      const picked = picks.get(fact);
      return picked && count(picked.sku) === 1
        ? { ...fact, sku: picked.sku, skuNote: `Sticker is hard to read: ${picked.sku} is filled in because ${picked.why}. Check it` }
        : { ...fact, skuNote: `Sticker is hard to read, maybe ${fact.skuOptions.join(' or ')}` };
    }),
  }));
}

/** Under which name a row is remembered: its SKU, or its number while it has none. */
export const issuedKey = (sku: string | null | undefined, partNumber: string | null | undefined) =>
  sku ? sku : `#${numberKey(partNumber)}`;

type Known = Pick<
  SheetDraft,
  'item' | 'title' | 'price' | 'priceBasis' | 'priceRange' | 'categoryId' | 'categoryName' | 'checks'
> & { from: string; marketAt?: string | null };

const NOT_LOOKED_UP = {
  title: '', price: null, priceBasis: '', priceRange: '', categoryId: null, categoryName: null,
};

const fromDraft = (draft: DriveSheetFolder['drafts'][number]): Known => ({
  ...draft,
  from: 'Photos, AI and eBay',
});

function fromFacts(folder: DriveSheetFolder, facts: PhotoFacts): Known {
  const { partNumber, note } = rowPartNumber(folder.partNumber, facts);
  return {
    item: draftItem(facts, partNumber, null).item,
    ...NOT_LOOKED_UP,
    checks: [...(note ? [note] : []), ...facts.problems, 'eBay not searched yet: vehicles and category are missing'],
    from: 'Photos and AI',
  };
}

function known(folder: DriveSheetFolder, sku: string): Known | null {
  const draft = folder.drafts.find((d) => d.item.sku === sku);
  if (draft) return fromDraft(draft);
  const facts = folder.facts.find((f) => f.sku === sku);
  if (facts) return fromFacts(folder, facts);
  const item = folder.items.find((i) => i.sku === sku);
  return item
    ? {
        item, ...NOT_LOOKED_UP,
        checks: item.problems, from: 'Photos, AI and catalogue',
      }
    : null;
}

/**
 * An item without a sticker has a SKU once a person typed one and uploaded it:
 * it is known by its photos, and must not be offered again as a blank row.
 */
function withTypedSkus(folder: DriveSheetFolder): DriveSheetFolder {
  const read = new Set(folder.facts.map((f) => f.sku));
  const typed = folder.items.filter((i) => i.sku && !read.has(i.sku));
  const skuOf = (photoIds: string[]) =>
    typed.find((i) => i.photoIds.some((id) => photoIds.includes(id)))?.sku ?? null;
  return {
    ...folder,
    facts: folder.facts.map((f) => (f.sku ? f : { ...f, sku: skuOf(f.photoIds) })),
    drafts: folder.drafts.map((d) =>
      d.item.sku ? d : { ...d, item: { ...d.item, sku: skuOf(d.item.photoIds) } },
    ),
  };
}

/** Items whose sticker nobody could find. */
function nameless(folder: DriveSheetFolder): Known[] {
  const drafts = folder.drafts.filter((d) => !d.item.sku);
  const drafted = new Set(drafts.flatMap((d) => d.item.photoIds));
  return [
    ...drafts.map(fromDraft),
    ...folder.facts
      .filter((f) => !f.sku && !f.photoIds.some((id) => drafted.has(id)))
      .map((f) => fromFacts(folder, f)),
  ];
}

const day = (at: string | Date) =>
  new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Karachi' });

/**
 * What a person wrote in the last upload of this SKU: a later sheet must not
 * undo it. Stock comes from the catalogue, photos and prices from this sheet.
 */
function writtenBefore(last: LastUsed | undefined, partNumber: string): Cells {
  if (!last?.cells || !samePart(last.cells['Part Number'], partNumber)) return {};
  const { Price, ...cells } = last.cells;
  const all: Record<string, string> = {
    ...Object.fromEntries((last.empty ?? []).map((heading) => [heading, ''])),
    ...cells,
  };
  const about = aboutThePart(all);
  return Object.fromEntries(
    [...Object.entries(about), ...(Price ? [['Price', Price]] : [])].filter(([heading]) =>
      (DRIVE_SHEET_HEADERS as readonly string[]).includes(heading),
    ),
  );
}

/**
 * The make is one of the vehicles the row names. "Mini Cooper" was uploaded as
 * the make of 36 rows that fit a "Mini | Cooper", and kept on every later sheet.
 */
function makeOfVehicles(make: string, vehicles: string): string {
  const makes = parseVehicleText(vehicles).map((v) => v.make);
  return !makes.length || makes.some((m) => m.toLowerCase() === make.trim().toLowerCase())
    ? make
    : makes[0];
}

/** "2012-2018 Audi A6 Front Left Air Duct": the wording the pipeline reads. */
function shortText(item: PhotoItem): string {
  const [car] = item.vehicles;
  return [
    yearRange(car), car?.make ?? item.brand, car?.model, item.position, item.partName,
  ].filter(Boolean).join(' ');
}

/**
 * One row per sticker SKU, and one without a SKU while it may be missing.
 * Catalogue SKUs of the same number are only named: 13 of 15 checked on
 * 2026-12-30 belonged to an older unit, whose listing an upload would overwrite.
 */
export function driveSheetRows(
  folders: DriveSheetFolder[],
  products: ReadonlyMap<string, SheetProduct> = new Map(),
  photoUrls: ReadonlyMap<string, string> = new Map(),
  lastUsed: ReadonlyMap<string, LastUsed> = new Map(),
): DriveSheetRow[] {
  const all = folders.map(withTypedSkus).flatMap((folder) => {
    const row = (sticker: string | null, blank: string, about: Known | null = null): DriveSheetRow => {
      const item = about?.item;
      const product = sticker ? products.get(sticker) : undefined;
      const partNumber = item?.partNumber || folder.partNumber;
      const numbers = [partNumber, folder.partNumber, ...(item?.otherPartNumbers ?? [])];
      // The sticker on the part decides (owner, 2027-01-02): the catalogue is
      // corrected with this sheet. The row only names what the upload replaces.
      const taken = Boolean(
        product && (product.mpn || product.oem) &&
          !anySamePart([product.mpn, product.oem], numbers),
      );
      const own = taken ? undefined : product;
      const soldOut = Boolean(own) && !((own?.quantity ?? 0) > 0);
      const last = sticker && !taken ? lastUsed.get(sticker) : undefined;
      const written = writtenBefore(last, partNumber);
      const facts = folder.facts.find((f) =>
        sticker ? f.sku === sticker : !f.sku && f.photoIds.some((id) => item?.photoIds.includes(id)),
      );
      const checks = [
        ...(facts?.skuNote ? [facts.skuNote] : []),
        ...(!sticker && item && folder.stickerSkus.length
          ? [`This folder also has ${folder.stickerSkus.join(', ')}: delete this row if it is the same item`]
          : []),
        ...(taken
          ? [`The catalogue has ${sticker} as "${product?.title}" (${product?.mpn ?? product?.oem}). Uploading corrects it to this part`]
          : []),
        ...(soldOut ? ['Quantity is 0 in the catalogue: enter one only if it is in stock'] : []),
        ...(about?.checks ?? []).filter((check) => !(facts?.skuNote && check === NO_STICKER)),
      ];
      // eBay's price, else the house price; the catalogue's only tells what changes.
      const listed = own?.price && own.price > 0 ? own.price : null;
      const price = about?.price ?? (item ? HOUSE_PRICE : null);
      if (written.Price) {
        checks.push(`Price is the one you uploaded on ${day(last!.uploaded!)}`);
      } else if (item && !about?.price) {
        checks.push(
          `${about && 'marketAt' in about && !about.marketAt ? 'Not looked up on eBay yet' : 'No eBay price for this number'}: Price is the house price${listed && Math.abs(listed - HOUSE_PRICE) >= 1 ? ` (catalogue: $${listed.toFixed(2)})` : ''}`,
        );
      } else if (own?.listed && listed && price && Math.abs(listed - price) >= 1) {
        checks.push(`Listed at $${listed.toFixed(2)} now: uploading changes it to the eBay price`);
      } else if (price && price < HOUSE_PRICE) {
        checks.push(`The eBay price is below the house price of $${HOUSE_PRICE}`);
      }
      if (!written.Price && about?.price && about.price > 5 * HOUSE_PRICE && / 1 eBay seller /.test(about.priceBasis)) {
        checks.push('Only one seller has this number, at a high price: check the price');
      }
      const complete = item && shortText(item);
      const machine: Cells = {
          'Part Number': partNumber,
          Price: price ? price.toFixed(2) : '',
          Quantity: soldOut ? '' : String(own?.quantity ?? (item ? 1 : '')),
          'Vehicle Make': item?.vehicles[0]?.make ?? item?.brand ?? '',
          Description: complete || '',
          'Image URLs': (item?.photoIds ?? [])
            .map((id) => photoUrls.get(id)).filter(Boolean).slice(0, 24).join('|'),
          SKU: sticker ?? '',
          Check: checks.join('; '),
          Title: about?.title || (item ? composeTitle(item) : ''),
          Brand: item?.brand ?? '',
          'Part Name': item?.partName ?? '',
          Position: item?.position ?? '',
          Condition: item ? CONDITION_WORDS[item.condition] : '',
          'Fits Vehicles': vehicleText(item?.vehicles ?? []),
          // It picks the shipping policy: an estimate counts as 3 kg at least.
          'Weight Major': item?.packedWeightKg ? String(Math.max(3, item.packedWeightKg)) : '',
          'Other Part Numbers': item?.otherPartNumbers.join(', ') ?? '',
          Color: item?.color ?? '',
          Material: item?.material ?? '',
          'Country of Origin': item?.countryOfOrigin ?? '',
          Features: item?.features.join(', ') ?? '',
          'eBay Category': about?.categoryName ?? '',
          'eBay Category ID': about?.categoryId ?? item?.categoryId ?? '',
          'eBay Prices': [about?.priceRange, about?.priceBasis && `Price is the ${about.priceBasis}`, about?.priceBasis && about.marketAt && `Searched ${day(about.marketAt)}`].filter(Boolean).join('. '),
          'Listing Description': item?.description ?? '',
          'Drive Folder': folder.name,
          'Filled From': about ? about.from : sticker ? 'Sticker' : blank,
          'Already Listed': own?.listed ? 'Yes: uploading updates it' : '',
          'Exported Before': [
            last?.uploaded && `Uploaded ${day(last.uploaded)}`,
            last?.exported && `Exported ${day(last.exported)}`,
          ].filter(Boolean).join(', '),
          Status: folder.status,
      };
      const cells: Cells = {
        ...machine,
        ...written,
        ...(Object.keys(written).length ? { 'Filled From': 'Your last upload' } : {}),
      };
      cells['Vehicle Make'] = makeOfVehicles(cells['Vehicle Make'] ?? '', cells['Fits Vehicles'] ?? '');
      return {
        folderIds: [folder.id],
        cells,
        machine,
        sure: samePart(facts?.stickerNumber, partNumber),
      };
    };
    const rows = [
      ...folder.stickerSkus.map((sku) => row(sku, '', known(folder, sku))),
      ...nameless(folder).map((about) => row(null, '', about)),
    ];
    if (rows.length && !folder.unread) return rows;
    const why = !folder.unread
      ? 'Blank: no sticker found in the photos'
      : rows.length
        ? 'Blank: newer photos not read yet'
        : 'Blank: photos not read yet';
    const others = folder.catalogueSkus.filter((sku) => !folder.stickerSkus.includes(sku));
    const same = others.length
      ? `Same part number in catalogue: ${others.slice(0, 5).join(', ')}${others.length > 5 ? ' …' : ''}`
      : '';
    const open = row(null, why);
    if (same) {
      open.cells.Check = [open.cells.Check, same].filter(Boolean).join('; ');
    }
    return [...rows, open];
  });
  const rows = onePerSku(all);
  alikePerNumber(rows);
  return rows;
}

/** How many sellers the price of a row comes from; 0 without an eBay price. */
const sellers = (cells: Cells) =>
  Number(/^.*Price is the .*? (\d+) eBay sellers?/.exec(cells['eBay Prices'] ?? '')?.[1] ?? 0);

/**
 * Rows of one number in one condition have one price: the one most sellers
 * stand behind. A search or an answer that failed for one of them also left its
 * vehicles, brand, weight or category blank; those come from the others. What a
 * person uploaded stays.
 */
export function alikePerNumber(rows: Array<Pick<DriveSheetRow, 'cells' | 'machine'>>): void {
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = partKey(row.cells['Part Number']);
    if (key.length < 5) continue;
    const group = `${key}|${row.cells.Condition ?? ''}`;
    groups.set(group, [...(groups.get(group) ?? []), row]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const before = group.map((row) => ({ row, cells: { ...row.cells } }));
    const ranked = [...before].sort((a, b) => sellers(b.cells) - sellers(a.cells));
    const best = ranked[0].cells;
    for (const { row, cells } of before) {
      const give = (values: Cells) => {
        for (const [heading, value] of Object.entries(values) as Array<[keyof Cells, string]>) {
          const own = row.cells[heading] === row.machine[heading];
          row.machine[heading] = value;
          if (own) row.cells[heading] = value;
        }
      };
      if (sellers(best) && best !== cells && best.Price !== cells.Price && cells.Price === row.machine.Price) {
        const rest = (row.cells.Check ?? '')
          .split('; ')
          .filter((check) => !/^(No eBay price for this number|Not looked up on eBay yet|The eBay price is below|Listed at \$)/.test(check));
        give({
          Price: best.Price,
          'eBay Prices': best['eBay Prices'],
          Check: [...rest, `Price as for ${best.SKU || 'the other row'}, the same number`].filter(Boolean).join('; '),
        });
      }
      for (const headings of [
        ['Fits Vehicles'], ['Brand'], ['Vehicle Make'], ['Weight Major'], ['eBay Category ID', 'eBay Category'],
      ] as Array<Array<keyof Cells>>) {
        if (cells[headings[0]]) continue;
        const from = ranked.find((other) => other.cells[headings[0]])?.cells;
        if (!from) continue;
        give(Object.fromEntries(headings.map((heading) => [heading, from[heading] ?? ''])));
        const alike = from['Part Name'] === cells['Part Name'] && from.Position === cells.Position;
        if (headings[0] === 'Fits Vehicles' && alike) give({ Title: from.Title, Description: from.Description });
      }
    }
  }
}

/**
 * A SKU is in the file once: an upload writes one listing per SKU, so the last
 * row would win unseen. The same part in several folders becomes one row; of
 * different parts only the one its sticker names keeps the SKU.
 */
function onePerSku(rows: DriveSheetRow[]): DriveSheetRow[] {
  const groups = new Map<string, DriveSheetRow[]>();
  for (const row of rows) {
    const sku = row.cells.SKU?.trim().toUpperCase();
    if (sku) groups.set(sku, [...(groups.get(sku) ?? []), row]);
  }
  const dropped = new Set<DriveSheetRow>();
  for (const [sku, same] of groups) {
    const parts: DriveSheetRow[] = [];
    for (const row of same) {
      const main = parts.find((p) => samePart(p.cells['Part Number'], row.cells['Part Number']));
      if (!main) {
        parts.push(row);
        continue;
      }
      merge(main, row);
      dropped.add(row);
    }
    if (parts.length < 2) continue;
    const named = parts.filter((p) => p.sure);
    for (const row of parts) {
      const others = parts.filter((p) => p !== row).map((p) => p.cells['Drive Folder']).join(', ');
      const keeps = named.length === 1 && named[0] === row;
      const note = keeps
        ? `${sku} is also read in folder ${others}, which shows another part`
        : `Sticker says ${sku}, but so does another part in folder ${others}. Look at the sticker and type the right SKU`;
      for (const cells of [row.cells, row.machine]) {
        cells.Check = [note, cells.Check].filter(Boolean).join('; ');
        if (!keeps) cells.SKU = '';
      }
    }
  }
  return rows.filter((row) => !dropped.has(row));
}

/** One item with photos in two folders: the fuller row, with the photos of both. */
function merge(main: DriveSheetRow, other: DriveSheetRow): void {
  main.folderIds.push(...other.folderIds);
  main.sure ||= other.sure;
  for (const [cells, more] of [[main.cells, other.cells], [main.machine, other.machine]]) {
    const lists = {
      'Image URLs': [...new Set([cells, more].flatMap((c) => c['Image URLs']?.split('|') ?? []))]
        .filter(Boolean).slice(0, 24).join('|'),
      'Drive Folder': [cells, more].map((c) => c['Drive Folder']).join(' | '),
    };
    const looked = (c: Cells) => (c['eBay Category ID'] ? 1 : 0) + (c.Title ? 1 : 0) + (c.Brand ? 1 : 0);
    Object.assign(cells, looked(more) > looked(cells) ? more : {}, lists);
  }
}

export function buildDriveSheet(rows: DriveSheetRow[]): Buffer {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const XLSX = require('xlsx') as typeof import('xlsx');
  const sheet = XLSX.utils.aoa_to_sheet([
    ['#INFO', DRIVE_SHEET_NOTICE],
    [...DRIVE_SHEET_HEADERS],
    ...rows.map((row) => DRIVE_SHEET_HEADERS.map((heading) => row.cells[heading] ?? '')),
  ]);
  sheet['!cols'] = DRIVE_SHEET_HEADERS.map((heading) => ({ wch: WIDTHS[heading] ?? 18 }));
  const last = XLSX.utils.encode_col(DRIVE_SHEET_HEADERS.length - 1);
  sheet['!autofilter'] = { ref: `A2:${last}${rows.length + 2}` };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Pipeline');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
