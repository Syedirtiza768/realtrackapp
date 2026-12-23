/**
 * The vehicle of one spreadsheet row, read from that row alone.
 *
 * A sheet is not one donor car: inventory sheets mix makes and models. Nothing
 * here carries a vehicle from one row to another, and nothing is guessed. A row
 * that names no model gets no model, and a row that names no years gets none.
 */

// Spellings of a make as they appear in the "Vehicle Make" column or in text.
// Canonical names follow the eBay US vehicle list.
const MAKE_SPELLINGS = {
  'alfa romeo': 'Alfa Romeo', acura: 'Acura', 'aston martin': 'Aston Martin',
  audi: 'Audi', bentley: 'Bentley', bmw: 'BMW', buick: 'Buick', cadillac: 'Cadillac',
  chevrolet: 'Chevrolet', chevy: 'Chevrolet', chrysler: 'Chrysler', dodge: 'Dodge',
  ferrari: 'Ferrari', fiat: 'Fiat', ford: 'Ford', gmc: 'GMC', honda: 'Honda',
  hummer: 'Hummer', hyundai: 'Hyundai', infiniti: 'Infiniti', isuzu: 'Isuzu',
  jaguar: 'Jaguar', jeep: 'Jeep', kia: 'Kia', lamborghini: 'Lamborghini',
  'land rover': 'Land Rover', landrover: 'Land Rover', 'range rover': 'Land Rover',
  lexus: 'Lexus', lincoln: 'Lincoln', lincon: 'Lincoln', maserati: 'Maserati',
  mazda: 'Mazda', 'mercedes benz': 'Mercedes-Benz', mercedes: 'Mercedes-Benz',
  mercury: 'Mercury', mini: 'Mini', mitsubishi: 'Mitsubishi', nissan: 'Nissan',
  oldsmobile: 'Oldsmobile', pontiac: 'Pontiac', porsche: 'Porsche', porche: 'Porsche',
  ram: 'Ram', 'rolls royce': 'Rolls-Royce', saab: 'Saab', saturn: 'Saturn',
  scion: 'Scion', subaru: 'Subaru', suzuki: 'Suzuki', tesla: 'Tesla',
  toyota: 'Toyota', volkswagen: 'Volkswagen', vw: 'Volkswagen', volvo: 'Volvo',
};

// Also ordinary words ("mini fuse", "ram air duct"): in a description they are a
// make only as its first word.
const AMBIGUOUS = new Set(['mini', 'ram', 'mercury', 'saturn']);

/** " lower case words ", so that names match on word boundaries only. */
function words(text) {
  return ` ${String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/** The make a "Vehicle Make" cell names; an unknown make is kept as written. */
export function canonicalMake(cell) {
  const key = words(cell).trim();
  return MAKE_SPELLINGS[key] ?? String(cell ?? '').trim();
}

/**
 * The row's make. The column wins while the description agrees or names no
 * make; a description that names only another make is about the part in hand.
 */
export function rowMake(cell, description) {
  const column = canonicalMake(cell);
  const text = words(description);
  const lead = text.replace(/^( \d+)+ /, ' ');
  const named = Object.entries(MAKE_SPELLINGS)
    .map(([spelling, make]) => ({ spelling, make, at: text.indexOf(` ${spelling} `) }))
    .filter((hit) => hit.at >= 0)
    .filter((hit) => !AMBIGUOUS.has(hit.spelling) || hit.make === column || lead.startsWith(` ${hit.spelling} `))
    .sort((a, b) => a.at - b.at);
  if (!named.length || named.some((hit) => hit.make === column)) return column;
  return named[0].make;
}

/** Models of `models` (the make's vehicle-list names) the description names. */
export function rowModels(description, make, models) {
  let text = words(description);
  const found = [];
  const makeWords = words(make).trimEnd();
  for (const model of [...models].sort((a, b) => b.length - a.length)) {
    const name = words(model);
    if (name.trim().length < 2 || name === words(make)) continue;
    // A bare number ("500", "3") is a model only right behind its make.
    const wanted = /^ \d+ $/.test(name) ? `${makeWords}${name}` : name;
    const at = text.indexOf(wanted);
    if (at < 0) continue;
    found.push({ model, at: words(description).indexOf(name) });
    text = text.split(wanted).join(' | ');
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.model);
}

const fullYear = (yy) => (yy.length === 4 ? Number(yy) : Number(yy) + (Number(yy) > 50 ? 1900 : 2000));

// "2007-2015", "07-15", "2007-15". The guards keep part numbers ("8K0-819-503",
// "45287-33360") from being read as years.
const YEAR_RANGE = /(?<![A-Za-z0-9.-])((?:19|20)\d\d|\d\d)\s?[-–]\s?((?:19|20)\d\d|\d\d)(?![A-Za-z0-9.-])/g;
const SINGLE_YEAR = /(?<![A-Za-z0-9.-])((?:19[89]|20[0-3])\d)(?![A-Za-z0-9.-])/g;
// Open-ended years ("-13", "11-"): one bound only, so no range can be claimed.
const OPEN_YEAR = /(?<![A-Za-z0-9])-\s?\d\d(?![A-Za-z0-9.-])|(?<![A-Za-z0-9.-])\d\d-(?![A-Za-z0-9])/g;

/** Years the description states, or null. */
export function rowYears(description) {
  const text = String(description ?? '');
  const years = [];
  for (const [, a, b] of text.matchAll(YEAR_RANGE)) {
    const from = fullYear(a);
    const to = fullYear(b);
    if (from >= 1970 && to <= 2035 && to >= from && to - from <= 25) years.push(from, to);
  }
  if (!years.length) {
    for (const [, year] of text.matchAll(SINGLE_YEAR)) years.push(Number(year));
  }
  return years.length ? { from: Math.min(...years), to: Math.max(...years) } : null;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The description without what the title states separately. */
export function stripVehicleText(description, make, models, partNumber) {
  let text = String(description ?? '').replace(YEAR_RANGE, ' ').replace(OPEN_YEAR, ' ');
  const names = Object.entries(MAKE_SPELLINGS)
    .filter(([, canonical]) => canonical === make)
    .map(([spelling]) => spelling)
    // "Range Rover" also names a model; it is stripped with the models below.
    .filter((spelling) => spelling !== 'range rover')
    .concat(make ? [make] : [], models);
  for (const name of names.sort((a, b) => b.length - a.length)) {
    const pattern = escapeRe(name).replace(/(\\-| )+/g, '[\\s-]*');
    text = text.replace(new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, 'gi'), ' ');
  }
  // The part number, however it was spaced ("1C0 819 689").
  const key = String(partNumber ?? '').replace(/[^A-Za-z0-9]/g, '');
  if (key.length >= 5) {
    const spaced = key.split('').map(escapeRe).join('[\\s-]?');
    text = text.replace(new RegExp(`(?<![A-Za-z0-9])${spaced}(?![A-Za-z0-9])`, 'gi'), ' ');
  }
  return text.replace(/\s+/g, ' ').trim();
}
