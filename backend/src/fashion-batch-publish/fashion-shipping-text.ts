/**
 * Fashion listing descriptions: keep the shipping and returns lines of the
 * store description templates true for each listing (2026-12-16).
 *
 * The fashion stores' descriptions come from MergeKart (SellerPundit) EJS
 * templates. MergeKart applies one template per store and does not pass the
 * item location or the business policies into it, so the templates carried a
 * fixed origin ("Ships from Texas, USA", "warehouse in Farmers Branch",
 * "No customs or import fees for US buyers", "returns within 30 days") even on
 * listings located in Karachi or Dubai under other policies. The templates now
 * say neutral things ("Ships with tracking", "shown in this listing's Shipping
 * section"); this module rewrites those lines, and the older fixed ones, from
 * the listing's own merchant location and fulfillment / return policy.
 *
 * Pure string rules only: anything not recognised is left untouched.
 */

export interface ShippingTextContext {
  /** eBay merchant location address. Null when the location is unknown. */
  city?: string | null;
  stateOrProvince?: string | null;
  /** ISO 3166-1 alpha-2, e.g. US, PK, AE, GB. */
  country?: string | null;
  /** Country of the marketplace's buyers (EBAY_US → US). */
  marketplaceCountry?: string | null;
  /** Fulfillment policy handling time in business days. */
  handlingDays?: number | null;
  /** Return policy: null when unknown. */
  returnsAccepted?: boolean | null;
  returnDays?: number | null;
  /** Who pays to send a return back: SELLER (free returns) or BUYER. */
  returnShippingPayer?: string | null;
}

export interface ShippingTextResult {
  html: string;
  changed: boolean;
  /** Which rules matched (for reports and tests). */
  matched: string[];
}

const COUNTRY_LABEL: Record<string, string> = {
  US: 'USA',
  GB: 'UK',
  AE: 'UAE',
  PK: 'Pakistan',
  DE: 'Germany',
  AU: 'Australia',
  CA: 'Canada',
  CN: 'China',
  HK: 'Hong Kong',
  IN: 'India',
  IT: 'Italy',
  FR: 'France',
  TR: 'Turkey',
};

/** Marketplace id → buyers' country. */
export function marketplaceCountry(marketplaceId?: string | null): string | null {
  const m = (marketplaceId ?? '').toUpperCase();
  if (m === 'EBAY_US' || m === 'EBAY_MOTORS_US') return 'US';
  if (m === 'EBAY_GB') return 'GB';
  if (m === 'EBAY_DE') return 'DE';
  if (m === 'EBAY_AU') return 'AU';
  if (m === 'EBAY_CA' || m === 'EBAY_ENCA') return 'CA';
  if (m === 'EBAY_IT') return 'IT';
  if (m === 'EBAY_FR') return 'FR';
  return null;
}

function countryLabel(code?: string | null): string | null {
  const c = (code ?? '').trim().toUpperCase();
  if (!c) return null;
  return COUNTRY_LABEL[c] ?? c;
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** "Dallas, Texas - United States" → "Dallas, Texas"; "Dubai, AE" → "Dubai". */
function cleanCity(s: string): string {
  return s
    .split(' - ')[0]
    .replace(/,\s*(United States|USA|US|United Arab Emirates|UAE|AE|Pakistan|PK|United Kingdom|UK|GB)\s*$/i, '')
    .trim();
}

function titleCase(s: string): string {
  const t = s.trim();
  // eBay often stores cities in capitals (KARACHI); keep mixed-case input as is.
  if (t !== t.toUpperCase()) return t;
  return t.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

/** "Karachi, Pakistan", "Farmers Branch, Texas, USA"; null when unknown. */
export function placeLabel(ctx: ShippingTextContext): string | null {
  const country = countryLabel(ctx.country);
  if (!country) return null;
  const city = ctx.city?.trim() ? titleCase(cleanCity(ctx.city)) || null : null;
  const state =
    ctx.country?.toUpperCase() === 'US' && ctx.stateOrProvince?.trim()
      ? US_STATES[ctx.stateOrProvince.trim().toUpperCase()] ?? titleCase(ctx.stateOrProvince)
      : null;
  return [city, state, country].filter(Boolean).join(', ');
}

const US_STATES: Record<string, string> = {
  TX: 'Texas', CA: 'California', NY: 'New York', FL: 'Florida', NJ: 'New Jersey', IL: 'Illinois',
  GA: 'Georgia', PA: 'Pennsylvania', OH: 'Ohio', WA: 'Washington', NV: 'Nevada', AZ: 'Arizona',
};

const days = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const POLICY_SHIPPING = 'shown in this listing&#39;s Shipping section';
const POLICY_RETURNS = 'Returns are accepted as shown in this listing&#39;s return policy.';
/** A word joiner sometimes sits at the start of template text. */
const WJ = '⁠?';

type Rule = { name: string; re: RegExp; to: (ctx: ShippingTextContext, m: string[]) => string };

function domestic(ctx: ShippingTextContext): boolean | null {
  if (!ctx.country || !ctx.marketplaceCountry) return null;
  return ctx.country.toUpperCase() === ctx.marketplaceCountry.toUpperCase();
}

function customsSentence(ctx: ShippingTextContext): string {
  const d = domestic(ctx);
  if (d === true) {
    const who = ctx.marketplaceCountry!.toUpperCase() === 'US' ? 'US' : countryLabel(ctx.marketplaceCountry);
    return `No customs or import fees for ${who} buyers.`;
  }
  return 'Import duties and taxes may apply to international shipments.';
}

function returnsSentence(ctx: ShippingTextContext): string {
  if (ctx.returnsAccepted === false) return 'Returns are not accepted for this item, as shown in this listing&#39;s return policy.';
  if (ctx.returnsAccepted && ctx.returnDays && ctx.returnDays > 0) {
    const payer = (ctx.returnShippingPayer ?? '').toUpperCase();
    const who = payer === 'SELLER' ? ' (free return shipping)' : payer === 'BUYER' ? ' (buyer pays return shipping)' : '';
    return `Returns are accepted within ${ctx.returnDays} days${who}.`;
  }
  return POLICY_RETURNS;
}

const RULES: Rule[] = [
  {
    // MergeKart subtitle: "Men &middot; Ships from Texas, USA &ndash; Washed…"
    name: 'subtitle',
    re: /(&middot;(?:<\/span>)?\s*)Ships (?:from [A-Za-z0-9 ,.'-]{2,60}?|with tracking)(?=\s*(?:&|<|$))/g,
    to: (ctx, m) => {
      const place = placeLabel(ctx);
      return `${m[1]}${place ? `Ships from ${esc(place)}` : 'Ships with tracking'}`;
    },
  },
  {
    name: 'shippingHeading',
    re: /<h3>(?:Fast (?:US|UK) shipping from [^<]{2,40}|Tracked shipping(?: from [^<]{2,40})?)<\/h3>/g,
    to: (ctx) => {
      const where = ctx.city?.trim() ? titleCase(cleanCity(ctx.city)).split(',')[0] : countryLabel(ctx.country);
      return `<h3>Tracked shipping${where ? ` from ${esc(where)}` : ''}</h3>`;
    },
  },
  {
    name: 'origin',
    re: /<p>(?:All orders ship from our warehouse in [^<]{2,80}\.|The item location, delivery time and shipping cost are shown in this listing&#39;s Shipping section\.|This item ships from [^<]{2,80}\. Delivery time and shipping cost are shown in this listing&#39;s Shipping section\.)<\/p>/g,
    to: (ctx) => {
      const place = placeLabel(ctx);
      return place
        ? `<p>This item ships from ${esc(place)}. Delivery time and shipping cost are ${POLICY_SHIPPING}.</p>`
        : `<p>The item location, delivery time and shipping cost are ${POLICY_SHIPPING}.</p>`;
    },
  },
  {
    name: 'handling',
    re: /<li>(?:Orders are packed and handed to the carrier within \d+ business days?\.|The handling time is shown in this listing&#39;s Shipping section\.)<\/li>/g,
    to: (ctx) =>
      ctx.handlingDays && ctx.handlingDays > 0
        ? `<li>Orders are packed and handed to the carrier within ${days(ctx.handlingDays, 'business day')}.</li>`
        : `<li>The handling time is ${POLICY_SHIPPING}.</li>`,
  },
  {
    name: 'customs',
    re: /<li>(?:No customs or import fees for (?:US|UK|USA) buyers\.|Import duties and taxes may apply to international shipments\.)<\/li>/g,
    to: (ctx) => `<li>${customsSentence(ctx)}</li>`,
  },
  {
    name: 'returnsHeading',
    re: /<h3>Fuss-free (?:\d+-day )?returns<\/h3>/g,
    to: (ctx) =>
      ctx.returnsAccepted && ctx.returnDays && ctx.returnDays > 0
        ? `<h3>Fuss-free ${ctx.returnDays}-day returns</h3>`
        : '<h3>Fuss-free returns</h3>',
  },
  {
    name: 'returns',
    re: /<p>(?:Returns are accepted within \d+ days(?: \((?:free return shipping|buyer pays return shipping)\))?|Returns are accepted as shown in this listing&#39;s (?:eBay )?return policy|Returns are not accepted for this item, as shown in this listing&#39;s return policy)\.<\/p>/g,
    to: (ctx) => `<p>${returnsSentence(ctx)}</p>`,
  },
  {
    name: 'about',
    re: /ship it (?:from our (?:US|UK) warehouse|with tracking|from our warehouse in [^.<]{2,60}|from [A-Z][^.<]{1,60})\./g,
    to: (ctx) => {
      const place = placeLabel(ctx);
      return place ? `ship it from ${esc(place)}.` : 'ship it with tracking.';
    },
  },
  // FashionStory template
  {
    name: 'fsHandling',
    re: /<span><strong>Handling Time:<\/strong> (?:\d+ Business Days? Dispatch|As shown in the Shipping section)<\/span>/g,
    to: (ctx) =>
      `<span><strong>Handling Time:</strong> ${
        ctx.handlingDays && ctx.handlingDays > 0
          ? `${days(ctx.handlingDays, 'Business Day')} Dispatch`
          : 'As shown in the Shipping section'
      }</span>`,
  },
  {
    name: 'fsShipping',
    re: /<span><strong>Shipping:<\/strong> (?:Free shipping across USA|Tracked, options in the Shipping section|Tracked from [^<]{2,60})<\/span>/g,
    to: (ctx) => {
      const place = placeLabel(ctx);
      return `<span><strong>Shipping:</strong> ${place ? `Tracked from ${esc(place)}` : 'Tracked, options in the Shipping section'}</span>`;
    },
  },
  {
    name: 'fsShips',
    re: new RegExp(`<p>${WJ}Ships (?:from the USA |from [^<]{2,60} )?with tracking\\.</p>`, 'g'),
    to: (ctx) => {
      const place = placeLabel(ctx);
      return `<p>Ships ${place ? `from ${esc(place)} ` : ''}with tracking.</p>`;
    },
  },
  {
    name: 'fsCustoms',
    re: new RegExp(
      `<p>(?:<strong>${WJ}No customs fees or import duties</strong> for US buyers\\.|Import duties and taxes may apply to international shipments\\.|No customs or import fees for (?:US|UK|USA) buyers\\.)</p>`,
      'g',
    ),
    to: (ctx) => `<p>${customsSentence(ctx)}</p>`,
  },
  // Older Artistic Haul / PrimeWardrobe / FashionStory templates (Dubai)
  {
    name: 'dispatch',
    re: /Orders are dispatched from [A-Za-z .'-]{2,40}(?:, [A-Za-z .'-]{2,40})?, within \d+ business days? after cleared payment\./g,
    to: (ctx) => {
      const place = placeLabel(ctx);
      const when =
        ctx.handlingDays && ctx.handlingDays > 0
          ? `within ${days(ctx.handlingDays, 'business day')} after cleared payment`
          : 'within the handling time shown in this listing&#39;s Shipping section';
      return place ? `Orders are dispatched from ${esc(place)}, ${when}.` : `Orders are dispatched ${when}.`;
    },
  },
];

/**
 * Rewrite the template's shipping / returns lines for this listing. Lines
 * already correct come back unchanged, so `changed` is false on a second run.
 */
export function localizeShippingText(html: string, ctx: ShippingTextContext): ShippingTextResult {
  if (!html) return { html, changed: false, matched: [] };
  let out = html;
  const matched: string[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let hit = false;
    out = out.replace(rule.re, (...args) => {
      hit = true;
      // args: match, ...groups, offset, input
      return rule.to(ctx, args.slice(0, -2) as string[]);
    });
    if (hit) matched.push(rule.name);
  }
  return { html: out, changed: out !== html, matched };
}

/** A MergeKart store template (not Omni's own generated description). */
export function isTemplateDescription(html?: string | null): boolean {
  return (
    !!html &&
    /POWERED BY MERGEKART|<!-- TITLE & SUBTITLE -->|class="ahp ahp0"|class="pwp pwp0"|Fashion Story - Premium Collection|<h4>Shipping Details<\/h4>/i.test(html)
  );
}

/**
 * A catalogue description with nothing of its own: empty, a placeholder such as
 * "Description for AVP-15392-XL", the bare "Please review photos…" notice, or
 * Omni's generated text with at most two facts before its closing "Details not
 * listed were not confirmed…" line (buildFashionListingContent when the
 * attributes were empty). A live store template is kept instead of these.
 */
export function isPlaceholderDescription(text?: string | null, sku?: string | null): boolean {
  const t = (text ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return true;
  if (/^Description for \S+$/i.test(t)) return !sku || t.toLowerCase() === `description for ${sku}`.toLowerCase();
  if (/^Please review photos and item specifics carefully before purchase\.$/i.test(t)) return true;
  if (/Details not listed were not confirmed from the photos or seller notes and are omitted\.$/.test(t)) {
    const facts = t.replace(/Details not listed were not confirmed.*$/, '').match(/[A-Z][a-z ]+: /g) ?? [];
    return facts.length <= 2 && t.length < 260;
  }
  return false;
}

type Raw = Record<string, unknown> | null | undefined;

function periodDays(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'object') {
    const p = v as { value?: unknown; unit?: unknown };
    const n = Number(p.value);
    const unit = String(p.unit ?? 'DAY').toUpperCase();
    if (!Number.isFinite(n)) return null;
    if (unit === 'DAY' || unit === 'BUSINESS_DAY') return n;
    if (unit === 'MONTH') return n * 30;
  }
  return null;
}

/**
 * Build the context from an eBay inventory location address and the raw
 * fulfillment / return policy payloads (as synced into ebay_business_policies).
 */
export function shippingContextFrom(params: {
  address?: { city?: string | null; stateOrProvince?: string | null; country?: string | null } | null;
  fulfillmentPolicy?: Raw;
  returnPolicy?: Raw;
  marketplaceId?: string | null;
}): ShippingTextContext {
  const f = params.fulfillmentPolicy ?? null;
  const country = params.address?.country ?? null;
  const buyers = marketplaceCountry(params.marketplaceId);
  // eBay applies the policy's internationalOverride when the item ships from
  // outside the marketplace's country (e.g. a Dubai item on eBay US).
  const abroad = !!country && !!buyers && country.toUpperCase() !== buyers.toUpperCase();
  const base = params.returnPolicy ?? null;
  const intl = base ? ((base.internationalOverride ?? base.international_override) as Raw) : null;
  const r = abroad && intl ? intl : base;
  const accepted = r ? (r.returnsAccepted ?? r.returns_accepted) : undefined;
  const payer = r ? (r.returnShippingCostPayer ?? r.return_shipping_cost_payer) : undefined;
  return {
    city: params.address?.city ?? null,
    stateOrProvince: params.address?.stateOrProvince ?? null,
    country,
    marketplaceCountry: buyers,
    handlingDays: f ? periodDays(f.handlingTime ?? f.handling_time) : null,
    returnsAccepted: typeof accepted === 'boolean' ? accepted : null,
    returnDays: r ? periodDays(r.returnPeriod ?? r.return_period) : null,
    returnShippingPayer: typeof payer === 'string' ? payer : null,
  };
}
