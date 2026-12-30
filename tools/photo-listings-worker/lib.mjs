/** Pure helpers of the photo-listings worker; tested by lib.test.mjs. */

export const SIGNED_OUT = 'Claude Code is signed out on this PC. Run "claude" once and sign in.';

const SKU = /^[A-Z]{2,5}\d{0,2}-\d{2,6}$/;

export const cleanSku = (raw) => {
  const sku = String(raw ?? '').toUpperCase().replace(/\s+/g, '');
  return SKU.test(sku) ? sku : null;
};

const plain = (number) => String(number ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * The number of the same part for the other side: the next or previous one
 * (8R0827279 / 8R0827280). Sellers list pairs together, so it slips in from
 * their titles.
 */
export function isTwinNumber(a, b) {
  const split = (number) => plain(number).match(/^(.*?)(\d{1,3})([A-Z]*)$/);
  const [x, y] = [split(a), split(b)];
  return Boolean(x && y) && x[1] === y[1] && x[3] === y[3] && Math.abs(x[2] - y[2]) === 1;
}

/** SKUs our QR stickers gave, in the order the photos show them. */
export function skusFromCodes(photos) {
  const found = new Set();
  for (const photo of photos) {
    for (const code of photo.codes) {
      const sku = cleanSku(code);
      if (sku) found.add(sku);
    }
  }
  return [...found];
}

/**
 * How many photo series a folder holds. The Google Drive copy adds
 * `-<8 characters>` to a name that is taken, so `X_01.jpg` next to
 * `X_01-1a2b3c4d.jpg` means the part was photographed twice: two items.
 */
export function photoSeries(names) {
  const all = new Set(names);
  const copies = new Map();
  for (const name of names) {
    const base = name.replace(/-[\w-]{8}(\.[^.]+)$/, '$1');
    if (base !== name && all.has(base)) copies.set(base, (copies.get(base) ?? 1) + 1);
  }
  return Math.max(1, ...copies.values());
}

const BATCH_GAP_MS = 6 * 3_600_000;

/**
 * Photos of a folder by when they were added. A part number that comes in again
 * months later lands in the same folder, so each batch is a unit of its own with
 * its own sticker.
 */
export function photoBatches(photos) {
  const sorted = [...photos].sort((a, b) => Date.parse(a.addedAt) - Date.parse(b.addedAt));
  const batches = [];
  let last = -Infinity;
  for (const photo of sorted) {
    const at = Date.parse(photo.addedAt);
    if (at - last > BATCH_GAP_MS) batches.push([]);
    batches.at(-1).push(photo);
    last = at;
  }
  return batches;
}

/** Barcodes that can be a part number: not a SKU, not a long serial. */
export function numbersFromCodes(photos) {
  const found = new Set();
  for (const photo of photos) {
    for (const code of photo.codes) {
      if (!cleanSku(code) && /^[A-Z0-9 .-]{5,18}$/i.test(code) && /\d/.test(code)) {
        found.add(code.trim());
      }
    }
  }
  return [...found].slice(0, 5);
}

/** An item for a SKU that already has its listing: no AI needed. */
export const knownItem = (sku, partNumber, photoIds) => ({
  sku,
  skuSource: 'code',
  partNumber,
  otherPartNumbers: [],
  brand: null,
  partName: null,
  position: null,
  vehicles: [],
  condition: 'used',
  description: null,
  color: null,
  material: null,
  countryOfOrigin: null,
  features: [],
  packedWeightKg: null,
  categoryId: null,
  comparableIds: [],
  photoIds,
  confidence: 'medium',
  problems: [],
});

const clip = (value, max) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text.slice(0, max) : null;
};
/**
 * The buyer reads the description. Sentences about our own stickers, folders
 * or sources are dropped, whatever the prompt achieved.
 */
export function buyerText(raw) {
  const text = clip(raw, 3000);
  if (!text) return null;
  const internal =
    /\b(stickers?|SKU|folder|studio|market(place)? listings?|matching listings?|other listings?|sellers?|web ?(page|site|search)|photos? \d+|https?:|www\.|[\w.]+@[\w.]+)\b/i;
  const kept = text
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .filter((sentence) => !internal.test(sentence));
  return kept.join(' ') || null;
}

const clipList = (values, count, max) =>
  (Array.isArray(values) ? values : [])
    .map((v) => clip(v, max))
    .filter(Boolean)
    .slice(0, count);

const goodYears = (v) =>
  v.yearFrom >= 1950 &&
  v.yearTo >= v.yearFrom &&
  v.yearTo <= new Date().getFullYear() + 2 &&
  v.yearTo - v.yearFrom <= 30;

/** The answer about one listing's vehicles, cut to models that were offered. */
export function tidyVehicles(answer, models) {
  const offered = new Map(
    Object.entries(models).flatMap(([make, names]) =>
      Object.keys(names).map((model) => [`${make}|${model}`.toLowerCase(), { make, model }]),
    ),
  );
  const vehicles = (Array.isArray(answer?.vehicles) ? answer.vehicles : []).flatMap((v) => {
    // "Q7 2007-2027": the years of the list copied into the name.
    const model = String(v.model ?? '').replace(/\s+\(?(19|20)\d{2}.*$/, '').trim();
    const known = offered.get(`${v.make}|${model}`.toLowerCase());
    const entry = {
      ...known,
      yearFrom: Math.trunc(v.yearFrom),
      yearTo: Math.trunc(v.yearTo),
      evidence: v.evidence,
    };
    return known && goodYears(entry) ? [entry] : [];
  });
  return {
    vehicles: vehicles.slice(0, 20),
    sure: answer?.sure === true,
    reason: clip(answer?.reason, 900) ?? '',
  };
}

/**
 * Check and tidy the model's answer. What it may not do is enforced here and
 * again on the server: photo and listing ids must exist, a decoded SKU beats a
 * read one, and `code` is only claimed for a SKU the decoder really gave.
 */
export function tidyItems(answer, job) {
  const photoIds = new Set(job.photos.map((p) => p.id));
  const marketIds = new Set(job.market.map((m) => m.id));
  const decoded = skusFromCodes(job.photos);
  const maxYear = new Date().getFullYear() + 2;
  const items = (Array.isArray(answer?.items) ? answer.items : []).slice(0, 10);
  return items.map((item) => {
    const problems = clipList(item.problems, 10, 300);
    let sku = cleanSku(item.sku);
    // Only when it is the folder's one sticker: with two items in a folder, a
    // different SKU is the other item, not a misreading.
    const only = decoded.length === 1 && items.length === 1 && (job.skus ?? []).length <= 1;
    if (only && sku !== decoded[0]) {
      if (sku) problems.push(`The QR code says ${decoded[0]}, the text was read as ${sku}`);
      sku = decoded[0];
    }
    const mine = [...new Set(item.photoIds ?? [])].filter((id) => photoIds.has(id));
    const weight = Number(item.packedWeightKg);
    return {
      sku,
      skuSource: !sku ? 'none' : decoded.includes(sku) ? 'code' : 'sticker',
      partNumber: clip(item.partNumber, 80),
      otherPartNumbers: clipList(item.otherPartNumbers, 12, 80).filter(
        (n) => plain(n) !== plain(item.partNumber) && !isTwinNumber(n, item.partNumber),
      ),
      brand: clip(item.brand, 80),
      partName: clip(item.partName, 120),
      position: clip(item.position, 60),
      vehicles: (item.vehicles ?? [])
        .map((v) => ({
          make: clip(v.make, 60),
          model: clip(v.model, 80),
          yearFrom: Math.trunc(v.yearFrom),
          yearTo: Math.trunc(v.yearTo),
        }))
        .filter(
          (v) =>
            v.make &&
            v.model &&
            v.yearFrom >= 1950 &&
            v.yearTo >= v.yearFrom &&
            v.yearTo <= maxYear &&
            v.yearTo - v.yearFrom <= 30,
        )
        .slice(0, 20),
      condition: ['used', 'new', 'for_parts'].includes(item.condition) ? item.condition : 'used',
      description: buyerText(item.description),
      color: clip(item.color, 60),
      material: clip(item.material, 60),
      countryOfOrigin: clip(item.countryOfOrigin, 60),
      features: clipList(item.features, 6, 80),
      packedWeightKg: weight > 0 && weight <= 500 ? weight : null,
      categoryId: /^\d{2,12}$/.test(item.categoryId ?? '') ? item.categoryId : null,
      comparableIds: clipList(item.comparableIds, 50, 40).filter((id) => marketIds.has(id)),
      // With one item every photo belongs to it: none may get lost.
      photoIds:
        items.length === 1 && !mine.length ? job.photos.map((p) => p.id) : mine,
      confidence: ['high', 'medium', 'low'].includes(item.confidence) ? item.confidence : 'low',
      problems,
    };
  });
}

/**
 * SKUs that need a listing but were left out of the answer go to a person: an
 * item must never disappear because Claude described only its neighbour.
 */
export function addMissing(items, skus, listed, partNumber) {
  const given = new Set(items.map((item) => item.sku));
  const missing = skus.filter((sku) => !given.has(sku) && !listed.includes(sku));
  return [
    ...items,
    ...missing.map((sku) => ({
      ...knownItem(sku, partNumber, []),
      confidence: 'low',
      problems: ['Its sticker is in this folder, but its photos could not be told apart'],
    })),
  ];
}

const jsonLines = (stdout) =>
  stdout.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

/**
 * How full the plan's limits are. Claude Code says so with every run
 * (`rate_limit_event`), but the format is its own: null when it is missing.
 */
export function planUse(stdout) {
  const info = jsonLines(stdout).findLast((m) => m?.type === 'rate_limit_event')?.rate_limit_info;
  if (!info) return null;
  const window = (name) => ({
    used: Number(info.unifiedWindows?.[name]?.utilization) || 0,
    resetsAt: (Number(info.unifiedWindows?.[name]?.resetsAt) || 0) * 1000,
  });
  return {
    refused: info.status === 'rejected',
    resetsAt: (Number(info.resetsAt) || 0) * 1000,
    fiveHour: window('five_hour'),
    week: window('seven_day'),
  };
}

/**
 * The plan is shared with the owner's own work in Claude, which would stop too
 * once a limit is full. So the worker waits for the reset before that.
 */
export function planPause(use, limits, now = Date.now()) {
  if (!use) return null;
  const full = [
    use.refused && [use.resetsAt, 'The Claude limit is used up'],
    use.week.used >= limits.week && [use.week.resetsAt, 'The weekly Claude limit is nearly full'],
    use.fiveHour.used >= limits.fiveHour && [
      use.fiveHour.resetsAt,
      'The 5-hour Claude limit is nearly full',
    ],
  ].filter((entry) => entry && entry[0] > now);
  if (!full.length) return null;
  const [until, why] = full.sort((a, b) => b[0] - a[0])[0];
  return { until, reason: `${why}. Work goes on at ${new Date(until).toUTCString().slice(5, 22)} UTC` };
}

/** Read the result line of `claude -p --output-format stream-json`. */
export function readClaudeOutput(stdout) {
  const result = jsonLines(stdout).findLast((m) => m?.is_error !== undefined);
  if (!result) return { error: 'Claude gave no readable answer', kind: 'answer' };
  const message = typeof result.result === 'string' ? result.result : '';
  if (result.is_error) {
    if (/authenticate|log ?in|OAuth|API key/i.test(message)) {
      return { error: SIGNED_OUT, kind: 'signed_out' };
    }
    if (/limit|quota|overloaded|529|429/i.test(message)) {
      return { error: `Claude usage limit: ${message.slice(0, 200)}`, kind: 'limit' };
    }
    return { error: message.slice(0, 300) || 'Claude failed', kind: 'answer' };
  }
  if (result.structured_output) return { answer: result.structured_output };
  const json = message.match(/\{[\s\S]*\}/)?.[0];
  try {
    return { answer: JSON.parse(json) };
  } catch {
    return { error: 'Claude did not answer in the agreed format', kind: 'answer' };
  }
}
