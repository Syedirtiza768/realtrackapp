/** eBay Inventory item-specific values are capped at 65 characters (Motors Type, etc.). */
export const EBAY_ASPECT_VALUE_MAX_LENGTH = 65;

const EBAY_DE_ASPECT_NAME_MAP: Record<string, string> = {
  Brand: 'Hersteller',
  MPN: 'Herstellernummer',
  'Manufacturer Part Number': 'Herstellernummer',
  Type: 'Produktart',
  'Placement on Vehicle': 'Einbauposition',
  'OE/OEM Part Number': 'OE/OEM Referenznummer(n)',
  'Interchange Part Number': 'Vergleichsnummer',
  Material: 'Material',
  Color: 'Farbe',
  Features: 'Besonderheiten',
  Condition: 'Zustand',
  'Country/Region of Manufacture': 'Herstellungsland und -region',
  'Universal Fitment': 'Universelle Kompatibilität',
};

/** Truncate a single aspect value to eBay's 65-char limit, preferring a word boundary. */
export function truncateEbayAspectValue(
  value: string,
  maxLength: number = EBAY_ASPECT_VALUE_MAX_LENGTH,
): string {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  if (trimmed.length <= maxLength) return trimmed;
  const cut = trimmed.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > maxLength * 0.6) return cut.slice(0, lastSpace).trim();
  return cut.trim();
}

/** Enforce eBay aspect value length limits on every value in an aspects map. */
export function sanitizeListingAspects(
  aspects: Record<string, string[]>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, values] of Object.entries(aspects)) {
    const cleaned = (values ?? [])
      .map((v) => truncateEbayAspectValue(String(v ?? '')))
      .filter(Boolean);
    if (cleaned.length) out[name] = cleaned;
  }
  return out;
}

/** Map English inventory aspect keys to marketplace-local names (e.g. Brand → Hersteller on EBAY_DE). */
export function localizeAspectName(
  name: string,
  marketplaceId: string,
): string {
  if (marketplaceId?.toUpperCase() === 'EBAY_DE') {
    return EBAY_DE_ASPECT_NAME_MAP[name] ?? name;
  }
  return name;
}

/** Localize all aspect keys for a marketplace (used by direct Inventory API publish). */
export function localizeAspectsForMarketplace(
  aspects: Record<string, string[]>,
  marketplaceId: string,
): Record<string, string[]> {
  const sanitized = sanitizeListingAspects(aspects);
  if (marketplaceId?.toUpperCase() !== 'EBAY_DE') {
    return sanitized;
  }
  const out: Record<string, string[]> = {};
  for (const [name, values] of Object.entries(sanitized)) {
    out[localizeAspectName(name, marketplaceId)] = values;
  }
  return out;
}

/** Where a catalogue product keeps the item specifics beyond its own columns. */
export const ITEM_SPECIFICS_KEY = '_itemSpecifics';
/** Specifics that also have a column on the product, which people can edit. */
export const SPECIFIC_COLUMNS = {
  Type: 'partType',
  'Placement on Vehicle': 'placement',
  Material: 'material',
  Features: 'features',
  'Country of Origin': 'countryOfOrigin',
  'OE/OEM Part Number': 'oemPartNumber',
} as const;
type SpecificColumn = (typeof SPECIFIC_COLUMNS)[keyof typeof SPECIFIC_COLUMNS];
const ENGLISH_SITES = /^(EBAY_(US|GB|AU|CA|IE)|EBAY_MOTORS(_US)?|US|AU|UK|GB)$/i;

/** All stored item specifics; they are in English, so only for English sites. */
export function storedItemSpecifics(
  product:
    | ({ verticalAttributes?: Record<string, unknown> | null } & {
        [column in SpecificColumn]?: string | null;
      })
    | null
    | undefined,
  marketplaceId: string | null | undefined,
): Record<string, string[]> {
  const stored = product?.verticalAttributes?.[ITEM_SPECIFICS_KEY];
  if (!stored || typeof stored !== 'object') return {};
  if (!ENGLISH_SITES.test(marketplaceId?.trim() || 'EBAY_US')) return {};
  // The columns as they were when the specifics were written.
  const { columns = {} } = (product?.verticalAttributes?._sheetFinish ?? {}) as {
    columns?: Record<string, string | null>;
  };
  return Object.fromEntries(
    Object.entries(stored as Record<string, unknown>).flatMap(([name, values]) => {
      const column = SPECIFIC_COLUMNS[name as keyof typeof SPECIFIC_COLUMNS];
      const now = column && product?.[column];
      if (column && now !== undefined && (now || null) !== (columns[column] || null)) {
        return []; // Edited since: the column speaks for itself.
      }
      return Array.isArray(values) && values.length ? [[name, values.map(String)]] : [];
    }),
  );
}

/** Build eBay inventory item specifics from catalog / listing fields. */
export function buildListingAspects(input: {
  brand?: string | null;
  mpn?: string | null;
  partType?: string | null;
  upc?: string | null;
  oeOemPartNumber?: string | null;
  existing?: Record<string, string[]>;
}): Record<string, string[]> {
  const aspects: Record<string, string[]> = { ...(input.existing ?? {}) };

  const setAspect = (name: string, value: string | null | undefined) => {
    const v = value?.trim();
    if (!v) return;
    if (!aspects[name]?.length) {
      aspects[name] = [v];
    }
  };

  setAspect('Brand', input.brand);
  setAspect('MPN', input.mpn);
  setAspect('Type', input.partType);
  // eBay accepts this documented value when the source has no barcode.
  setAspect('UPC', input.upc?.trim() || 'Does not apply');
  setAspect('OE/OEM Part Number', input.oeOemPartNumber);

  // Always sanitize — existing/req aspects may carry raw OEM descriptions > 65 chars
  // (eBay rejects Type with error 25002 / "value … is too long").
  return sanitizeListingAspects(aspects);
}

export function isUsedEbayCondition(
  condition: string | null | undefined,
): boolean {
  if (!condition?.trim()) return false;
  const c = condition
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return c.startsWith('USED_') || c === 'FOR_PARTS_OR_NOT_WORKING';
}
