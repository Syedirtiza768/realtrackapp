/**
 * The words of automatic buyer messages: placeholders, what may not be in a
 * message, and garment measurements. Pure functions; the rules are in
 * docs/product/auto-messages.md.
 */
import { plainTitle } from '../channels/ebay/ebay-trading-desk.util.js';
import {
  FASHION_MEASUREMENT_TEMPLATES,
  fashionMeasurementTemplate,
  normalizeFashionMeasurementUnit,
  parseFashionMeasurement,
  type FashionMeasurementUnit,
} from '../verticals/fashion-measurements.js';

export const MESSAGE_TRIGGERS = ['sold', 'shipped', 'delivered'] as const;
export type MessageTrigger = (typeof MESSAGE_TRIGGERS)[number];

/** eBay's limit for a message to a buyer. */
export const MESSAGE_MAX = 2000;

/** Each placeholder, and the events after which it has a value. */
export const PLACEHOLDERS: Record<string, readonly MessageTrigger[]> = {
  buyer: MESSAGE_TRIGGERS,
  items: MESSAGE_TRIGGERS,
  order_number: MESSAGE_TRIGGERS,
  store_name: MESSAGE_TRIGGERS,
  measurements: MESSAGE_TRIGGERS,
  tracking_number: ['shipped', 'delivered'],
  carrier: ['shipped', 'delivered'],
  // The page needs the sale number, which is read together with the delivery.
  feedback_link: ['delivered'],
};

const PLACEHOLDER = /\{([^{}\n]{1,40})\}/g;

export function placeholdersIn(text: string): Set<string> {
  return new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]));
}

/** What is wrong with a message before it is saved; empty when nothing is. */
export function messageProblems(
  trigger: MessageTrigger,
  subject: string,
  body: string,
): string[] {
  const problems: string[] = [];
  for (const name of placeholdersIn(`${subject}\n${body}`)) {
    const works = Object.hasOwn(PLACEHOLDERS, name) ? PLACEHOLDERS[name] : null;
    if (!works) problems.push(`{${name}} is not a known placeholder.`);
    else if (!works.includes(trigger))
      problems.push(
        `{${name}} is only known ${works.length === 1 ? 'once the parcel is delivered' : 'once the order is shipped'}.`,
      );
  }
  if (placeholdersIn(subject).has('measurements'))
    problems.push('{measurements} does not fit in the subject.');
  // eBay removes messages with contact details or links to other sites.
  const text = `${subject}\n${body}`;
  if (/[^\s@{}]+@[^\s@{}]+\.[a-z]{2,}/i.test(text))
    problems.push('eBay does not allow e-mail addresses in messages.');
  const links = text.match(/(?:https?:\/\/|www\.)[^\s)]+/gi) ?? [];
  if (
    links.some(
      (l) =>
        !/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*ebay\.(?:com|de|fr|it|es|ca|co\.uk|com\.au)(?:[/?#]|$)/i.test(
          l,
        ),
    )
  )
    problems.push('eBay allows only links to eBay in messages.');
  return problems;
}

/** Fills the placeholders. Every name must have a value (see messageProblems). */
export function fill(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (all, name: string) =>
    Object.hasOwn(values, name) ? values[name] : all,
  );
}

// ─── Garment measurements ───

/** What a buyer calls it; the catalogue's labels are written for the team. */
const BUYER_LABEL: Record<string, string> = {
  chestMeasurement: 'Chest (armpit to armpit)',
  bodyLengthMeasurement: 'Length (shoulder to hem)',
  shoulderMeasurement: 'Shoulder width',
  sleeveMeasurement: 'Sleeve length',
};
const SOURCE_LABEL: Record<string, string> = {
  'chest / bust': BUYER_LABEL.chestMeasurement,
  'body length': BUYER_LABEL.bodyLengthMeasurement,
};
const KEY_LABEL = new Map(
  FASHION_MEASUREMENT_TEMPLATES.flatMap((t) =>
    t.points.map((p) => [p.key, BUYER_LABEL[p.key] ?? p.label] as const),
  ),
);

export type MeasuredValue = { label: string; value: number };
export type ItemMeasurements = {
  /**
   * ok: values and unit can go to the buyer. unit: values without a unit we
   * can trust. missing: no values. not_needed: not a garment.
   */
  state: 'ok' | 'unit' | 'missing' | 'not_needed';
  values: MeasuredValue[];
  unit: FashionMeasurementUnit | null;
  size: string | null;
};

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** No garment is this small in centimetres or this large in inches. */
const wrongUnit = (values: MeasuredValue[], unit: FashionMeasurementUnit) => {
  const largest = Math.max(...values.map((v) => v.value));
  return unit === 'cm' ? largest < 25 : largest > 75;
};

function sourceValues(raw: unknown): MeasuredValue[] {
  let list: unknown = raw;
  if (typeof raw === 'string')
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  if (!Array.isArray(list)) return [];
  return (list as Array<{ Name?: unknown; Value?: unknown } | null>).flatMap(
    (m) => {
      const name = text(m?.Name);
      const value = Number(m?.Value);
      return name && value > 0 && value < 1000
        ? [{ label: SOURCE_LABEL[name.toLowerCase()] ?? name, value }]
        : [];
    },
  );
}

/** The measurements of one catalogue item; `null` = not in the catalogue. */
export function measurementsOf(
  attributes: Record<string, unknown> | null,
): ItemMeasurements {
  const attrs = attributes ?? {};
  const size = text(attrs.size) || null;
  // Values someone typed for this item win over what came with an import.
  const typed = [...KEY_LABEL].flatMap(([key, label]) => {
    const value = parseFashionMeasurement(attrs[key]);
    return value === null ? [] : [{ label, value }];
  });
  const values =
    typed.length >= 2 ? typed : sourceValues(attrs._sourceMeasurements);
  const unit = normalizeFashionMeasurementUnit(attrs.measurementsUnit);
  const family = text(attrs.categoryFamily);
  // One value says too little about how something fits.
  if (values.length < 2)
    return {
      state:
        family === 'footwear' || family === 'accessories'
          ? 'not_needed'
          : 'missing',
      values,
      unit,
      size,
    };
  const sure =
    unit !== null &&
    attrs._measurementUnitReviewRequired !== true &&
    !wrongUnit(values, unit);
  return { state: sure ? 'ok' : 'unit', values, unit, size };
}

const number = (n: number) => String(Math.round(n * 100) / 100);

/** The lines a buyer reads; the title is named when there is more than one garment. */
export function measurementText(
  items: Array<{ title: string; measurements: ItemMeasurements }>,
): string {
  const garments = items.filter((i) => i.measurements.state === 'ok');
  return garments
    .map(({ title, measurements: m }) =>
      [
        garments.length > 1 ? plainTitle(title) : '',
        m.size ? `Tag size: ${m.size}` : '',
        ...m.values.map(
          (v) =>
            `${v.label}: ${number(v.value)} ${m.unit === 'in' ? 'inches' : 'cm'}`,
        ),
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

/**
 * The catalogue fields for what a person typed or confirmed. Throws a plain
 * message when it can't be right.
 */
export function measurementPatch(
  current: Record<string, unknown>,
  input: {
    unit: FashionMeasurementUnit;
    templateId?: string;
    values?: Record<string, number>;
  },
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    measurementsUnit: input.unit,
    _measurementUnitReviewRequired: false,
  };
  if (input.values) {
    const template = fashionMeasurementTemplate(input.templateId);
    if (!template) throw new Error('Choose what kind of garment it is.');
    const filled = Object.entries(input.values);
    for (const [key, value] of filled) {
      if (!template.points.some((p) => p.key === key))
        throw new Error('This measurement does not belong to that garment.');
      if (parseFashionMeasurement(value) === null)
        throw new Error(
          'Measurements are positive numbers such as 19 or 19.5.',
        );
      patch[key] = number(value);
    }
    if (filled.length < 2) throw new Error('Enter at least two measurements.');
    // Values of another garment type would otherwise stay and be sent along.
    for (const key of KEY_LABEL.keys())
      if (!(key in patch) && text(current[key])) patch[key] = '';
    patch.sizeChartTemplate = template.id;
  }
  patch._confirmedKeys = [
    ...new Set([
      ...(Array.isArray(current._confirmedKeys)
        ? (current._confirmedKeys as string[])
        : []),
      ...Object.keys(patch).filter((k) => !k.startsWith('_') && patch[k]),
    ]),
  ];
  const after = measurementsOf({ ...current, ...patch });
  if (after.state !== 'ok')
    throw new Error(
      after.values.length < 2
        ? 'There are no measurements to confirm. Type them in.'
        : `These numbers can't be ${input.unit === 'in' ? 'inches' : 'centimetres'}. Check the unit.`,
    );
  return patch;
}

// ─── Suggested messages ───

export type MessageDraft = {
  name: string;
  trigger: MessageTrigger;
  delayMinutes: number;
  subject: string;
  body: string;
};

/** A starting point for a store without messages; the team edits the words. */
export const SUGGESTED_MESSAGES: MessageDraft[] = [
  {
    name: 'Thank you',
    trigger: 'sold',
    delayMinutes: 5,
    subject: 'Thank you for your order',
    body: `Hi {buyer},

Thank you for ordering {items}. We are getting it ready and will send you the tracking number as soon as it ships.

If you have a question, just reply to this message.

{store_name}`,
  },
  {
    name: 'Message us first',
    trigger: 'sold',
    delayMinutes: 30,
    subject: 'We are here to help',
    body: `Hi {buyer},

If anything about your order is not right, or it takes longer than you expected, please message us here first. We will do our best to put it right quickly.

{store_name}`,
  },
  {
    name: 'Measurements',
    trigger: 'sold',
    delayMinutes: 60,
    subject: 'Measurements of your item',
    body: `Hi {buyer},

So that you can be sure of the fit, here are the measurements of your item:

{measurements}

Please go by these figures instead of the tag size or the size chart picture. The easiest check is to compare them with something similar that fits you well.

If you have a doubt about the fit, please reply to this message as soon as you can.

{store_name}`,
  },
  {
    name: 'On its way',
    trigger: 'shipped',
    delayMinutes: 10,
    subject: 'Your order is on its way',
    body: `Hi {buyer},

Good news: {items} is on its way to you with {carrier}. Your tracking number is {tracking_number}.

{store_name}`,
  },
  {
    name: 'Feedback',
    trigger: 'delivered',
    delayMinutes: 24 * 60,
    subject: 'How is your order?',
    body: `Hi {buyer},

Your parcel has arrived, and we hope you like {items}. If you have a minute, we would be grateful for your feedback:
{feedback_link}

If something is not right, please reply here and we will help.

{store_name}`,
  },
];
