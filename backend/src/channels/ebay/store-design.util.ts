/**
 * A store's listing design (docs/product/store-designs.md): blocks filled from
 * the part, rendered as HTML with inline styles. No database or eBay access.
 */

export const DESIGN_FONTS = [
  'Arial',
  'Verdana',
  'Trebuchet MS',
  'Georgia',
] as const;
export type DesignFont = (typeof DESIGN_FONTS)[number];
export type DesignLook = { accent: string; font: DesignFont };

export const DESIGN_BLOCKS = [
  'header',
  'title',
  'photos',
  'description',
  'condition',
  'specifics',
  'vehicles',
  'shipping',
  'returns',
  'text',
  'html',
] as const;
export type DesignBlockType = (typeof DESIGN_BLOCKS)[number];
export type DesignBlock = {
  type: DesignBlockType;
  /** Empty uses the site's own word, for example "Item specifics". */
  heading?: string;
  /** Plain text with {placeholders}; `html` keeps its markup. */
  text?: string;
  /** Header only: an uploaded logo or banner. */
  imageUrl?: string;
  /** Header: 'banner' fills the width. */
  imageStyle?: 'logo' | 'banner';
  /** Photos only. */
  count?: number;
};
export type StoreDesign = { look: DesignLook; blocks: DesignBlock[] };

export type DesignVehicle = {
  year: string;
  make: string;
  model: string;
  variant?: string;
  trim?: string;
  engine?: string;
};
export type DesignData = {
  storeName: string;
  marketplaceId: string;
  title: string;
  sku: string;
  /** The stored description, old wrapping included. */
  description: string;
  condition: string;
  specifics: Record<string, string[]>;
  vehicles: DesignVehicle[];
  photos: string[];
  returns: ReturnTerms | null;
  handlingDays: number | null;
};
export type ReturnTerms = {
  accepted: boolean;
  days: number | null;
  buyerPays: boolean | null;
};

/** eBay's limit for a listing description, markup included. */
export const EBAY_LISTING_HTML_MAX = 500_000;
const MAX_VEHICLE_ROWS = 60;

// ─── Words ───

type Words = Record<
  | 'description'
  | 'condition'
  | 'specifics'
  | 'vehicles'
  | 'shipping'
  | 'returns'
  | 'photos'
  | 'moreVehicles'
  | 'noReturns'
  | 'returnsUnknown'
  | 'buyerPays'
  | 'sellerPays',
  string
> & { inDays: (n: number) => string; handling: (n: number) => string };

const EN: Words = {
  description: 'Description',
  condition: 'Condition',
  specifics: 'Item specifics',
  vehicles: 'Fits these vehicles',
  shipping: 'Shipping',
  returns: 'Returns',
  photos: 'Photos',
  moreVehicles: 'More vehicles are in the compatibility list of this listing.',
  noReturns: 'Returns are not accepted.',
  returnsUnknown: 'See the return policy of this listing.',
  buyerPays: 'Buyer pays return shipping.',
  sellerPays: 'We pay return shipping.',
  inDays: (n) => `Returns accepted within ${n} days.`,
  handling: (n) =>
    n <= 0
      ? 'Sent on the same business day.'
      : `Sent within ${n} business day${n === 1 ? '' : 's'}.`,
};
const DE: Words = {
  description: 'Beschreibung',
  condition: 'Zustand',
  specifics: 'Artikelmerkmale',
  vehicles: 'Passend für diese Fahrzeuge',
  shipping: 'Versand',
  returns: 'Rücknahme',
  photos: 'Bilder',
  moreVehicles:
    'Weitere Fahrzeuge stehen in der Fahrzeugliste dieses Angebots.',
  noReturns: 'Keine Rücknahme.',
  returnsUnknown: 'Siehe Rücknahmebedingungen dieses Angebots.',
  buyerPays: 'Der Käufer trägt die Kosten der Rücksendung.',
  sellerPays: 'Wir tragen die Kosten der Rücksendung.',
  inDays: (n) => `Rücknahme innerhalb von ${n} Tagen.`,
  handling: (n) =>
    n <= 0
      ? 'Versand am selben Werktag.'
      : `Versand innerhalb von ${n} Werktag${n === 1 ? '' : 'en'}.`,
};
export const designWords = (marketplaceId: string): Words =>
  marketplaceId === 'EBAY_DE' ? DE : EN;

export function returnsText(t: ReturnTerms | null, w: Words): string {
  if (!t) return w.returnsUnknown;
  if (!t.accepted) return w.noReturns;
  return [
    t.days ? w.inDays(t.days) : w.returnsUnknown,
    t.buyerPays == null ? '' : t.buyerPays ? w.buyerPays : w.sellerPays,
  ]
    .filter(Boolean)
    .join(' ');
}

// ─── Cleaning stored descriptions ───

export const escapeHtml = (s: string) =>
  s
    .replace(
      /&(?!(?:[a-z][a-z0-9]{1,30}|#\d{1,7}|#x[0-9a-f]{1,6});)/gi,
      '&amp;',
    )
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const VOID_TAGS = new Set(['br', 'hr']);
/** Kept without their attributes; every other tag is dropped and its text kept. */
const KEPT_TAGS: Record<string, string> = {
  p: 'p',
  br: 'br',
  hr: 'hr',
  b: 'b',
  strong: 'b',
  i: 'i',
  em: 'i',
  u: 'u',
  ul: 'ul',
  ol: 'ol',
  li: 'li',
  div: 'div',
  h1: 'h4',
  h2: 'h4',
  h3: 'h4',
  h4: 'h4',
  h5: 'h4',
  h6: 'h4',
  table: 'table',
  thead: 'thead',
  tbody: 'tbody',
  tr: 'tr',
  th: 'th',
  td: 'td',
};
const TAG_STYLE: Record<string, string> = {
  p: 'margin:0 0 10px',
  ul: 'margin:0 0 10px;padding-left:20px',
  ol: 'margin:0 0 10px;padding-left:20px',
  h4: 'margin:14px 0 6px;font-size:16px',
  table: 'width:100%;border-collapse:collapse;margin:0 0 10px',
  th: 'text-align:left;padding:6px 8px;border-bottom:1px solid #ddd',
  td: 'padding:6px 8px;border-bottom:1px solid #eee;vertical-align:top',
};

/** Only simple formatting survives; tags are closed even when the text was cut. */
export function cleanHtml(html: string): string {
  const source = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(
      /<(script|style|head|title|noscript)\b[\s\S]*?(<\/\1\s*>|$)/gi,
      '',
    );
  const out: string[] = [];
  const open: string[] = [];
  let at = 0;
  for (const m of source.matchAll(
    /<\s*(\/?)\s*([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi,
  )) {
    out.push(escapeHtml(source.slice(at, m.index)));
    at = m.index + m[0].length;
    const tag = KEPT_TAGS[m[2].toLowerCase()];
    if (!tag) {
      out.push(' ');
      continue;
    }
    if (VOID_TAGS.has(tag)) {
      if (!m[1]) out.push(`<${tag}>`);
    } else if (!m[1]) {
      open.push(tag);
      out.push(
        TAG_STYLE[tag] ? `<${tag} style="${TAG_STYLE[tag]}">` : `<${tag}>`,
      );
    } else if (open.includes(tag)) {
      for (let t = open.pop(); t; t = open.pop()) {
        out.push(`</${t}>`);
        if (t === tag) break;
      }
    }
  }
  // A tag cut in half by a length limit is dropped.
  out.push(escapeHtml(source.slice(at).replace(/<[^<>]*$/, '')));
  while (open.length) out.push(`</${open.pop()}>`);
  let result = out.join('');
  for (let before = ''; before !== result; ) {
    before = result;
    result = result.replace(
      /<(p|div|ul|ol|li|h4|b|i|u|table|thead|tbody|tr)(?: style="[^"]*")?>(?:\s|&nbsp;)*<\/\1>/g,
      '',
    );
  }
  return result.replace(/[ \t]{2,}/g, ' ').trim();
}

/** What is inside the div that starts at `from`, up to its own closing tag. */
function insideDiv(html: string, from: number): string {
  const start = html.indexOf('>', from) + 1;
  if (!start) return '';
  let depth = 1;
  for (const m of html.slice(start).matchAll(/<(\/?)div\b[^>]*>/gi)) {
    depth += m[1] ? -1 : 1;
    if (!depth) return html.slice(start, start + m.index);
  }
  return html.slice(start);
}

const POLICY =
  /^\W*(payments?|shipping|delivery|returns?|refunds?|handling|international|import duties|versand|zahlung|rückgabe|rücknahme)(\s+(policy|time|buyers?|information|details|terms|&|and|returns?))*\s*[:\-–]/i;

/**
 * The product text of a stored description. Most of the catalogue's 52,000
 * descriptions carry an older design with another store's banner and fixed
 * payment, shipping and return terms; a store's own design replaces those.
 */
export function productText(
  stored: string,
  options: { withoutVehicles?: boolean } = {},
): string {
  const html = stored
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?(<\/\1\s*>|$)/gi, '')
    .trim();
  // Only known tags make it HTML; "D >> -" and "<part>" are plain text.
  if (
    !/<\/?(p|br|div|span|b|strong|i|em|u|ul|ol|li|h[1-6]|table|t[rdh]|font|center|a|img)\b[^>]*>/i.test(
      html,
    )
  )
    return html
      ? html
          .split(/\n\s*\n/)
          .map(
            (p) =>
              `<p style="${TAG_STYLE.p}">${escapeHtml(p.trim()).replace(/\n/g, '<br>')}</p>`,
          )
          .join('')
      : '';

  let core = html;
  const inner = (marker: RegExp) => {
    const at = html.search(marker);
    return at < 0 ? null : insideDiv(html, at);
  };
  const tabbed = inner(/<div[^>]*class="[^"]*\bproduct-description\b/i);
  const wrapped = inner(/<div[^>]*class="[^"]*\bproduct-details\b/i);
  const boxed = /<h2[^>]*>\s*Product Information\s*<\/h2>\s*(?=<div)/i.exec(
    html,
  );
  if (tabbed != null) core = tabbed;
  else if (wrapped != null)
    core = wrapped
      .replace(/<div[^>]*class="[^"]*\bseller-info\b[\s\S]*$/i, '')
      .replace(/<h[1-6][^>]*>\s*Product Description\s*<\/h[1-6]>/i, '')
      // The old store's own promises, for example "tested by … Quality Team".
      .replace(/<ul[^>]*list-style:\s*none[\s\S]*?(<\/ul>|$)/gi, '');
  else if (boxed) core = insideDiv(html, boxed.index + boxed[0].length);
  else
    // A page title at the top repeats the listing's title.
    core = html.replace(
      /^((?:\s*<div[^>]*>)*)\s*<h[12][^>]*>[\s\S]*?<\/h[12]>/i,
      '$1',
    );

  if (options.withoutVehicles)
    core = core
      .replace(
        /<h([2-5])[^>]*>[^<]*\b(compatib|fitment|fits)[^<]*<\/h\1>[\s\S]*?(?=<h[2-5]\b|$)/gi,
        '',
      )
      .replace(
        /<p[^>]*>\s*(<b>|<strong>)?\s*(compatibility|fitment)\s*:[\s\S]*?<\/p>/gi,
        '',
      );
  core = core
    .replace(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi, (all, _tag, text: string) =>
      POLICY.test(visible(text)) ? '' : all,
    )
    .replace(
      /<h([2-5])[^>]*>([^<]*)<\/h\1>[\s\S]*?(?=<h[2-5]\b|$)/gi,
      (all, _n, text: string) => (POLICY.test(`${visible(text)}:`) ? '' : all),
    );
  const cleaned = cleanHtml(core);
  return visible(cleaned) ? cleaned : cleanHtml(html);
}

// ─── A store's own HTML ───

const ACTIVE =
  /<\s*\/?\s*(script|style|iframe|frame|form|input|button|select|textarea|object|embed|applet|link|meta|base|svg|video|audio)\b/i;

/** Why eBay would refuse this HTML, or null. */
export function ownHtmlProblem(html: string): string | null {
  const tag = ACTIVE.exec(html)?.[1];
  if (tag) return `eBay does not allow <${tag.toLowerCase()}> in descriptions`;
  if (/<[^>]*\son[a-z]+\s*=/i.test(html))
    return 'eBay does not allow scripts such as onclick';
  if (/(javascript|vbscript|data)\s*:/i.test(html.replace(/&#?\w+;/g, '')))
    return 'eBay does not allow javascript: or data: addresses';
  for (const m of html.matchAll(
    /\b(href|src|background|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
  )) {
    const url = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (!/^https:\/\//i.test(url))
      return `Addresses must start with https:// (${url.slice(0, 60) || 'empty'})`;
    if (m[1].toLowerCase() === 'href') {
      const host = /^https:\/\/([^/?#]+)/i.exec(url)?.[1].toLowerCase() ?? '';
      if (!/(^|\.)ebay\.(com|co\.uk|de|com\.au|ca|fr|it|es)$/.test(host))
        return `eBay allows links to eBay pages only (${host})`;
    }
  }
  if (/url\(\s*['"]?(?!https:)/i.test(html))
    return 'Background pictures must start with https://';
  return null;
}

// ─── Rendering ───

export const DESIGN_PLACEHOLDERS = [
  'title',
  'sku',
  'mpn',
  'brand',
  'store',
  'condition',
  'returns',
  'handling',
] as const;

/** Plain text: empty lines make paragraphs, lines starting with "- " a list. */
function plainToHtml(text: string): string {
  return text
    .trim()
    .split(/\n\s*\n/)
    .map((part) => {
      const lines = part.split('\n').map((l) => l.trim());
      return lines.every((l) => /^[-•]\s+/.test(l))
        ? `<ul style="${TAG_STYLE.ul}">${lines.map((l) => `<li>${l.replace(/^[-•]\s+/, '')}</li>`).join('')}</ul>`
        : `<p style="${TAG_STYLE.p}">${lines.join('<br>')}</p>`;
    })
    .join('');
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export function renderDesign(design: StoreDesign, data: DesignData): string {
  const w = designWords(data.marketplaceId);
  const { accent, font } = design.look;
  const onAccent = luminance(accent) > 0.4 ? '#111111' : '#ffffff';
  const first = (...names: string[]) =>
    names
      .map(
        (n) =>
          Object.entries(data.specifics).find(
            ([k]) => k.toLowerCase() === n.toLowerCase(),
          )?.[1]?.[0],
      )
      .find(Boolean) ?? '';
  const returns = returnsText(data.returns, w);
  const handling =
    data.handlingDays == null ? '' : w.handling(data.handlingDays);
  const values: Record<(typeof DESIGN_PLACEHOLDERS)[number], string> = {
    title: data.title,
    sku: data.sku,
    mpn: first('MPN', 'Manufacturer Part Number', 'Herstellernummer'),
    brand: first('Brand', 'Hersteller'),
    store: data.storeName,
    condition: data.condition,
    returns,
    handling,
  };
  const fill = (text: string, escaped = true) => {
    const out = escaped ? escapeHtml(text) : text;
    return out.replace(/\{([a-z]+)\}/g, (all, name: string) =>
      name in values ? escapeHtml(values[name as keyof typeof values]) : all,
    );
  };
  const section = (heading: string, body: string) =>
    body
      ? `<div style="margin:0 0 18px"><h3 style="margin:0 0 8px;padding:0 0 6px;font-size:18px;color:#111;border-bottom:2px solid ${accent}">${heading}</h3>${body}</div>`
      : '';
  const cell = (tag: 'th' | 'td', text: string) =>
    `<${tag} style="${TAG_STYLE[tag]}">${escapeHtml(text)}</${tag}>`;
  const hasVehicles =
    data.vehicles.length > 0 &&
    design.blocks.some((b) => b.type === 'vehicles');

  const render = (b: DesignBlock): string => {
    const heading = b.heading?.trim()
      ? fill(b.heading.trim())
      : ((w as Record<string, unknown>)[b.type] as string | undefined);
    const extra = b.text?.trim() ? plainToHtml(fill(b.text)) : '';
    const titled = (body: string) => section(heading ?? '', body);
    switch (b.type) {
      case 'header': {
        const name = heading ?? escapeHtml(data.storeName);
        const image = b.imageUrl
          ? `<img src="${escapeHtml(b.imageUrl)}" alt="${name}" style="${b.imageStyle === 'banner' ? 'display:block;width:100%;height:auto' : 'max-height:70px;max-width:220px;vertical-align:middle'}">`
          : '';
        if (image && b.imageStyle === 'banner')
          return `<div style="margin:0 0 18px">${image}</div>`;
        return `<div style="margin:0 0 18px;padding:16px 20px;background:${accent};color:${onAccent};text-align:center;font-size:22px;font-weight:bold">${image || name}</div>`;
      }
      case 'title':
        return `<h2 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#111">${escapeHtml(data.title)}</h2>`;
      case 'photos': {
        const photos = data.photos.slice(0, b.count ?? 1);
        return photos.length
          ? `<div style="margin:0 0 18px;text-align:center">${photos.map((url) => `<img src="${escapeHtml(url)}" alt="${escapeHtml(data.title)}" style="display:block;max-width:100%;height:auto;margin:0 auto 10px">`).join('')}</div>`
          : '';
      }
      case 'description':
        return titled(
          productText(data.description, { withoutVehicles: hasVehicles }) +
            extra,
        );
      case 'condition':
        return titled(
          (data.condition
            ? `<p style="${TAG_STYLE.p}">${escapeHtml(data.condition)}</p>`
            : '') + extra,
        );
      case 'specifics': {
        const rows = Object.entries(data.specifics).filter(
          ([name, v]) =>
            v.length && !(name === 'UPC' && /does not apply/i.test(v[0])),
        );
        return titled(
          rows.length
            ? `<table style="${TAG_STYLE.table}">${rows.map(([name, v]) => `<tr>${cell('td', name).replace('style="', 'style="width:38%;font-weight:bold;')}${cell('td', v.join(', '))}</tr>`).join('')}</table>`
            : '',
        );
      }
      case 'vehicles': {
        if (!data.vehicles.length) return '';
        const cols = (
          ['year', 'make', 'model', 'variant', 'trim', 'engine'] as const
        ).filter((c) => data.vehicles.some((v) => v[c]));
        const names =
          w === DE
            ? {
                year: 'Baujahr',
                make: 'Marke',
                model: 'Modell',
                variant: 'Variante',
                trim: 'Ausstattung',
                engine: 'Motor',
              }
            : {
                year: 'Year',
                make: 'Make',
                model: 'Model',
                variant: 'Variant',
                trim: 'Trim',
                engine: 'Engine',
              };
        const more =
          data.vehicles.length > MAX_VEHICLE_ROWS
            ? `<p style="${TAG_STYLE.p}">${w.moreVehicles}</p>`
            : '';
        return titled(
          `<table style="${TAG_STYLE.table}"><tr>${cols.map((c) => cell('th', names[c])).join('')}</tr>${data.vehicles
            .slice(0, MAX_VEHICLE_ROWS)
            .map(
              (v) =>
                `<tr>${cols.map((c) => cell('td', v[c] ?? '')).join('')}</tr>`,
            )
            .join('')}</table>${more}${extra}`,
        );
      }
      case 'shipping':
        return titled(
          (handling
            ? `<p style="${TAG_STYLE.p}">${escapeHtml(handling)}</p>`
            : '') + extra,
        );
      case 'returns':
        return titled(
          `<p style="${TAG_STYLE.p}">${escapeHtml(returns)}</p>${extra}`,
        );
      case 'text':
        return heading
          ? section(heading, extra)
          : extra && `<div style="margin:0 0 18px">${extra}</div>`;
      case 'html':
        return b.text?.trim()
          ? `<div style="margin:0 0 18px">${fill(b.text, false)}</div>`
          : '';
    }
  };
  return `<div style="max-width:800px;margin:0 auto;font-family:'${font}',Arial,sans-serif;font-size:15px;line-height:1.5;color:#333">${design.blocks.map(render).join('')}</div>`;
}

/** Ready-made designs a store can start from; the words follow the eBay site. */
export function starterDesigns(
  marketplaceId: string,
): Array<StoreDesign & { name: string }> {
  const de = marketplaceId === 'EBAY_DE';
  const shipping = de
    ? 'Wir versenden mit Sendungsverfolgung.'
    : 'We send every parcel with tracking.';
  const check = de
    ? 'Bitte vergleichen Sie vor dem Kauf die Teilenummer mit Ihrem alten Teil. Bei Fragen schreiben Sie uns über eBay.'
    : 'Please compare the part number with your old part before you buy. Not sure? Send us a message on eBay.';
  const checkHeading = de ? 'Vor dem Kauf' : 'Before you buy';
  return [
    {
      name: de ? 'Klar' : 'Clean',
      look: { accent: '#1d4ed8', font: 'Arial' },
      blocks: [
        { type: 'title' },
        { type: 'description' },
        { type: 'specifics' },
        { type: 'vehicles' },
        { type: 'text', heading: checkHeading, text: check },
        { type: 'shipping', text: shipping },
        { type: 'returns' },
      ],
    },
    {
      name: de ? 'Mit Kopfzeile' : 'Store header',
      look: { accent: '#111827', font: 'Arial' },
      blocks: [
        { type: 'header' },
        { type: 'title' },
        { type: 'photos', count: 1 },
        { type: 'description' },
        { type: 'condition' },
        { type: 'specifics' },
        { type: 'vehicles' },
        { type: 'text', heading: checkHeading, text: check },
        { type: 'shipping', text: shipping },
        { type: 'returns' },
      ],
    },
    {
      name: de ? 'Kurz' : 'Short',
      look: { accent: '#b45309', font: 'Verdana' },
      blocks: [
        { type: 'title' },
        { type: 'description' },
        { type: 'vehicles' },
        { type: 'text', text: `{handling} {returns}\n\n${check}` },
      ],
    },
  ];
}
