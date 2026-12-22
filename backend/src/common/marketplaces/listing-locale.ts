/**
 * How an auto-parts listing is written for each eBay site: language, spelling,
 * what buyers call the parts, title order and fixed headings. One source for
 * the localisation prompt, the store-list export and the assistant tools.
 */

export type ListingSite = 'US' | 'AU' | 'GB' | 'DE';

export interface ListingLocale {
  site: ListingSite;
  ebayName: string;
  language: string;
  /** Spelling and vocabulary rules, written for a model or a person. */
  writing: string[];
  titleOrder: string;
  headings: { part: string; fits: string; condition: string };
  /** What the used-and-original suffix is on this site. */
  usedSuffix: string;
}

export const LISTING_LOCALES: Readonly<Record<ListingSite, ListingLocale>> = {
  US: {
    site: 'US',
    ebayName: 'eBay Motors US (ebay.com)',
    language: 'American English',
    writing: [
      'American spelling: color, center, tire, aluminum, molding.',
      'American part names: hood, trunk, fender, turn signal, parking brake, rocker panel, liftgate.',
      'Sides are Left (driver) and Right (passenger).',
    ],
    titleOrder:
      '[Years] [Make] [Model/Generation] [Position] [Part name] [OEM part number] OEM Used',
    headings: { part: 'About this part', fits: 'Fits', condition: 'Condition' },
    usedSuffix: 'OEM Used',
  },
  AU: {
    site: 'AU',
    ebayName: 'eBay Australia (ebay.com.au)',
    language: 'Australian English',
    writing: [
      'Australian spelling: colour, centre, tyre, aluminium, moulding.',
      'Australian part names: bonnet, boot, guard (not fender), indicator (not turn signal), handbrake, tail light, tailgate, side skirt.',
      'When the facts give a side, write LH or RH (or Left or Right), never "driver side" or "passenger side". When they give no side, write no side.',
      'Never change which side of the car a part is from.',
      'Do not claim the part suits Australian-delivered or right-hand-drive vehicles unless the facts say so.',
    ],
    titleOrder:
      '[Make] [Model/Generation] [Years] [Position] [Part name] [OEM part number] Genuine Used',
    headings: { part: 'About this part', fits: 'Suits', condition: 'Condition' },
    usedSuffix: 'Genuine Used',
  },
  GB: {
    site: 'GB',
    ebayName: 'eBay UK (ebay.co.uk)',
    language: 'British English',
    writing: [
      'British spelling: colour, centre, tyre, aluminium, moulding.',
      'British part names: bonnet, boot, wing (not fender), indicator (not turn signal), wing mirror, handbrake, silencer, tailgate, sill.',
      'When the facts give a side, write Left (N/S) or Right (O/S), never "driver side" or "passenger side". When they give no side, write no side.',
      'Never change which side of the car a part is from.',
      'Do not claim the part suits UK or right-hand-drive vehicles unless the facts say so.',
    ],
    titleOrder:
      '[Make] [Model/Generation] [Years] [Position] [Part name] [OEM part number] Genuine Used',
    headings: { part: 'About this part', fits: 'Fits', condition: 'Condition' },
    usedSuffix: 'Genuine Used',
  },
  DE: {
    site: 'DE',
    ebayName: 'eBay Germany (ebay.de)',
    language: 'German (de-DE)',
    writing: [
      'Write native German as a German parts dealer would, not a word-for-word translation. Use the words buyers search for: Außentürgriff, Kotflügel, Stoßstange, Scheinwerfer, Rückleuchte, Außenspiegel, Motorhaube, Heckklappe, Steuergerät.',
      'Positions are vorne, hinten, links, rechts, innen, außen, oben, unten. "Links" means left as seen from the driver\'s seat.',
      'Join German compound nouns (Steuergerätabdeckung, not "Steuergerät Abdeckung") and translate English feature names (park assist = Einparkhilfe).',
      'No English words except brand names, model names and part numbers. "OEM" and "Original" are fine.',
      'Use German number format (1,5 l) and metric units. Do not convert or invent a measurement.',
    ],
    titleOrder:
      '[Marke] [Modell/Baureihe] [Baujahre] [Teilebezeichnung] [Einbauposition] [Teilenummer] Original Gebraucht',
    headings: { part: 'Artikelbeschreibung', fits: 'Passend für', condition: 'Zustand' },
    usedSuffix: 'Original Gebraucht',
  },
};

/** `AU`, `EBAY_AU`, `UK`, `EBAY_GB` → the listing site, or null. */
export function listingSite(value: string | null | undefined): ListingSite | null {
  const key = (value ?? '').trim().toUpperCase().replace(/^EBAY_/, '');
  if (key === 'UK') return 'GB';
  if (key === '' || key === 'MOTORS' || key === 'MOTORS_US') return 'US';
  return key in LISTING_LOCALES ? (key as ListingSite) : null;
}

/** The site's writing rules as short lines, for instructions to a person or a tool. */
export function writingRules(site: ListingSite): string[] {
  const locale = LISTING_LOCALES[site];
  return [
    `Write every title, description, item specific value and condition note in ${locale.language}, for ${locale.ebayName}. Text you were given may be in another language or for another site: rewrite it, do not copy it.`,
    ...locale.writing,
    `Title order: ${locale.titleOrder}.`,
  ];
}
