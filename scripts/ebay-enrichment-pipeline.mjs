#!/usr/bin/env node
/**
 * ebay-enrichment-pipeline.mjs (fast/deterministic mode)
 *
 * Fast reprocessing pipeline — skips VIN decode, Browse API, and live Taxonomy.
 * Everything is derived from the input sheet + the MVL database:
 *   - Part number & description come straight from the sheet.
 *   - Make from the sheet's "Vehicle Make" column; model & year from the
 *     filename or row description (works for any make, not a fixed list).
 *   - Title is a deterministic template; the year range comes from MVL.
 *   - Category from a deterministic keyword table (9886 fallback), no API.
 *   - Compatibility rows fully populated from MVL (one per fitment).
 *   - AI (OpenRouter) is used ONLY to polish the description text.
 */

import fs from 'fs';
import path from 'path';
import XLSX from 'xlsx';
import OpenAI from 'openai';
import { amount, readUploadWorkbook } from './lib/read-upload.mjs';
import { parseWeightKg, rowShippingPolicy, weightColumn } from './lib/row-shipping-policy.mjs';

// ── Config ──
const INPUT = process.env.PIPELINE_INPUT_FILE;
const OUTPUT_DIR = process.env.PIPELINE_OUTPUT_DIR;
const JOB_ID = process.env.PIPELINE_JOB_ID;

if (!INPUT || !OUTPUT_DIR || !JOB_ID) {
  console.error('Missing PIPELINE_INPUT_FILE, PIPELINE_OUTPUT_DIR, or PIPELINE_JOB_ID');
  process.exit(1);
}

const CONFIG = {
  // Item/store location shown on eBay (NOT warehouse bin / storage location).
  location: 'Dubai, AE',
  defaultConditionId: '3000',
  defaultFormat: 'FixedPrice',
  defaultDuration: 'GTC',
  defaultQuantity: 1,
  marketplace: process.env.PIPELINE_TARGET_MARKETPLACE || 'US',
  shippingProfile: process.env.PIPELINE_SHIPPING_PROFILE || '',
  shippingByKg: JSON.parse(process.env.PIPELINE_SHIPPING_BY_KG || '[]'),
  returnProfile: process.env.PIPELINE_RETURN_PROFILE || '',
  paymentProfile: process.env.PIPELINE_PAYMENT_PROFILE || '',
  storeId: process.env.PIPELINE_STORE_ID || '',
};

// ── Helpers ──
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (v) => (v == null ? '' : String(v).trim());

/** Strip Excel-quoted / multiline junk from SKUs (e.g. `"VW-0643-FS-SEATMH\n"`). */
function cleanSku(v) {
  let s = clean(v);
  if (!s) return '';
  // Unwrap a single pair of wrapping quotes when the cell was Excel-escaped.
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1);
  }
  return s.replace(/[\r\n\t]+/g, '').replace(/\s+/g, '').trim();
}

function progress(stage, data = {}) {
  const pairs = Object.entries({ stage, ...data })
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  console.log(`[PROGRESS] ${pairs}`);
}

function titleCase(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// eBay Motors titles reject/penalize symbols beyond basic punctuation, but
// supplier sheets frequently carry stray characters (®, ™, #, %, quotes, …)
// straight through the description into the title. Keep letters, digits,
// spaces, and the punctuation actually meaningful in automotive titles
// (hyphenated part numbers, "A/C", "w/o") — drop everything else rather than
// passing supplier noise into the published title.
function stripTitleSpecialChars(s) {
  return String(s || '')
    .replace(/[^A-Za-z0-9\s\-/&.,+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Vehicle info extraction from filename + description ──
const MAKE_ALIASES = {
  audi: 'Audi', bmw: 'BMW', gmc: 'GMC', vw: 'Volkswagen',
  volkswagen: 'Volkswagen', lincoln: 'Lincoln', lincon: 'Lincoln',
  benz: 'Mercedes-Benz', mercedes: 'Mercedes-Benz', mb: 'Mercedes-Benz',
  porche: 'Porsche', porsche: 'Porsche', landrover: 'Land Rover',
  'land rover': 'Land Rover', rolls: 'Rolls-Royce', bentley: 'Bentley',
  maserati: 'Maserati', lexus: 'Lexus', toyota: 'Toyota',
  mazda: 'Mazda', honda: 'Honda', nissan: 'Nissan', hyundai: 'Hyundai',
  kia: 'Kia', subaru: 'Subaru', infiniti: 'Infiniti', acura: 'Acura',
  dodge: 'Dodge', chrysler: 'Chrysler', jeep: 'Jeep', ram: 'Ram',
  chevrolet: 'Chevrolet', chevy: 'Chevrolet', ford: 'Ford',
  cadillac: 'Cadillac', buick: 'Buick', saturn: 'Saturn',
  pontiac: 'Pontiac', oldsmobile: 'Oldsmobile', mercury: 'Mercury',
  volvo: 'Volvo', saab: 'Saab', jaguar: 'Jaguar', mini: 'Mini',
  fiat: 'Fiat', alfa: 'Alfa Romeo', 'alfa romeo': 'Alfa Romeo',
  'land rover': 'Land Rover', rover: 'Land Rover',
  scion: 'Scion', isuzu: 'Isuzu', suzuki: 'Suzuki', mitsubishi: 'Mitsubishi',
};

function extractVehicleFromFilename(filename) {
  const base = filename.replace(/\.(xlsx?|csv)$/i, '').replace(/^\d+_/, '');
  const vinMatch = base.match(/\b([A-HJ-NPR-Z0-9]{17})\b/i);
  const vin = vinMatch ? vinMatch[1].toUpperCase() : null;
  // Remove VIN indicator text AND any bare 17-char VIN token from the name.
  // The VIN is captured separately above; if left in it pollutes both the
  // title and the MVL model lookup (e.g. model "Ghibli ZAM57XSA3F1153518"
  // fails to match "Ghibli" in the MVL table -> no compatibility rows).
  let cleaned = base.replace(/\bVIN\b\s*[A-HJ-NPR-Z0-9]{17}\b/gi, '').trim();
  if (vin) {
    cleaned = cleaned.replace(new RegExp('\\b' + vin + '\\b', 'gi'), '').trim();
  }
  // Also drop any other stray 17-char VIN-like token (upper/lower)
  cleaned = cleaned.replace(/\b[A-HJ-NPR-Za-hj-npr-z0-9]{17}\b/g, '').trim();
  // Remove trailing numbers/dates that look like timestamps
  cleaned = cleaned.replace(/\s*\d{10,}\s*/g, '').trim();
  // Try to extract year, make, model
  const yearMatch = cleaned.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? parseInt(yearMatch[0]) : null;
  // Extract make
  const cleanedLower = cleaned.toLowerCase();
  let make = null;
  for (const [alias, canonical] of Object.entries(MAKE_ALIASES)) {
    if (cleanedLower.includes(alias)) {
      make = canonical;
      break;
    }
  }
  // Try to get model from what's left after year+make
  let model = null;
  if (make) {
    const makeIdx = cleaned.toLowerCase().indexOf(make.toLowerCase());
    const afterMake = cleaned.substring(makeIdx + make.length).trim();
    // Model is typically the next word(s) before color or other metadata
    const modelWords = afterMake.split(/[\s,\-_]+/).filter(w =>
      w &&
      !/^\(?\d+\)?$/.test(w) &&              // stray sequence numbers like "2" or "(1)"
      !/^[A-HJ-NPR-Z0-9]{17}$/i.test(w) &&      // residual VIN token
      !/silver|black|white|blue|red|green|grey|gray|gold|brown|testing|test|xlsx|xls|csv|sheet|part/i.test(w)
    ).slice(0, 3);
    if (modelWords.length) {
      model = modelWords.join(' ').replace(/[,\.]+$/, '').trim();
      // Clean up common suffixes that aren't model names
      model = model.replace(/\s+\d+$/, '').trim(); // trailing numbers
      if (!model) model = null;
    }
    // If model equals the make (e.g. "2015 MAZDA MAZDA ..." → model="MAZDA"),
    // it's a duplicate, not a real model name — discard it so downstream code
    // can try descriptions or VIN decode.
    if (model && make && model.toLowerCase() === make.toLowerCase()) {
      model = null;
    }
  }
  return { year, make, model, vin, rawName: cleaned };
}

// Extract model + year from free text (filename or a row description) given a
// known make. Works for ANY make — not just the ones in MAKE_ALIASES — because
// the make is supplied (from the sheet's "Vehicle Make" column) rather than
// detected from a hardcoded list. Descriptions reliably start "YEAR MAKE MODEL
// <part>", so anchoring on the make yields the model.
const MODEL_STOP_WORDS =
  /^(front|rear|back|left|right|upper|lower|inner|outer|lh|rh|fr|rr|driver|passenger|used|oem|oe|genuine|with|w\/|for|assembly|complete)$/i;

function extractModelYear(text, make) {
  const s = String(text || '');
  const yearMatch = s.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? parseInt(yearMatch[0]) : null;
  let model = null;
  if (make) {
    const mk = make.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = s.match(new RegExp(mk + '\\s+([A-Za-z0-9][A-Za-z0-9\\- ]{0,24})', 'i'));
    if (m) {
      const toks = m[1].trim().split(/\s+/);
      const modelToks = [];
      for (const t of toks) {
        if (MODEL_STOP_WORDS.test(t) || /^\d{5,}$/.test(t) || /^[A-HJ-NPR-Z0-9]{17}$/i.test(t)) break;
        modelToks.push(t);
        if (modelToks.length >= 2) break;
      }
      model = modelToks.join(' ').replace(/[,\.]+$/, '').trim() || null;
    }
  }
  return { year, model };
}

/**
 * VIN pattern-based model lookup for common makes when NHTSA fails
 * (e.g. non-US-market VINs). Uses the VDS section (chars 4-8) to
 * identify the platform/model.
 */
function decodeVinPattern(vin) {
  const v = String(vin || '').toUpperCase();
  if (v.length < 8) return null;
  const vds = v.substring(3, 8);

  if (/^JM[0-9]/.test(v)) {
    if (/^BM[0-9]/.test(vds)) return '3';
    if (/^BP[0-9]/.test(vds)) return '3';
    if (/^GJ[0-9]/.test(vds)) return '6';
    if (/^GH[0-9]/.test(vds)) return '6';
    if (/^KE[0-9]/.test(vds)) return 'CX-5';
    if (/^DL[0-9]/.test(vds)) return 'CX-30';
    if (/^DJ[0-9]/.test(vds)) return 'CX-3';
    if (/^ND[0-9]/.test(vds)) return 'MX-5';
    if (/^NE[0-9]/.test(vds)) return 'MX-5';
    if (/^NC[0-9]/.test(vds)) return 'MX-5';
    if (/^ER[0-9]/.test(vds)) return 'CX-70';
    if (/^KH[0-9]/.test(vds)) return 'CX-9';
    if (/^TC[0-9]/.test(vds)) return 'CX-90';
  }
  if (/^JT[0-9A-Z]/.test(v)) {
    if (/^A[0-9]RE/.test(vds)) return 'RAV4';
    if (/^A[0-9]RP/.test(vds)) return 'RAV4';
    if (/^B[0-9]FK/.test(vds)) return '4Runner';
    if (/^N[0-9]JA/.test(vds)) return 'Tacoma';
    if (/^H[0-9]JA/.test(vds)) return 'Highlander';
    if (/^E[0-9]BA/.test(vds)) return 'Camry';
    if (/^F[0-9]JA/.test(vds)) return 'Corolla';
  }
  if (/^JH[M4]/.test(v)) {
    if (/^C[0-9]4/.test(vds)) return 'Civic';
    if (/^E[0-9]4/.test(vds)) return 'Accord';
    if (/^R[0-9]4/.test(vds)) return 'CR-V';
    if (/^G[0-9]4/.test(vds)) return 'Pilot';
  }
  if (/^WB[A-Z]/.test(v)) {
    if (/^3[0-9]/.test(vds)) return '3 Series';
    if (/^5[0-9]/.test(vds)) return '5 Series';
    if (/^7[0-9]/.test(vds)) return '7 Series';
  }
  if (/^WD[A-Z]/.test(v)) {
    if (/^C[0-9]/.test(vds)) return 'C-Class';
    if (/^E[0-9]/.test(vds)) return 'E-Class';
    if (/^S[0-9]/.test(vds)) return 'S-Class';
  }
  return null;
}

function extractPosition(desc) {
  const s = String(desc || '').toLowerCase();
  const pos = [];
  if (/\bfront\b|\bfr\b/.test(s)) pos.push('Front');
  if (/\brear\b|\brr\b/.test(s)) pos.push('Rear');
  if (/\bleft\b|\blh\b|\bdriver\b/.test(s)) pos.push('Left');
  if (/\bright\b|\brh\b|\bpassenger\b/.test(s)) pos.push('Right');
  if (/\bupper\b/.test(s)) pos.push('Upper');
  if (/\blower\b/.test(s)) pos.push('Lower');
  if (/\binner\b/.test(s)) pos.push('Inner');
  if (/\bouter\b/.test(s)) pos.push('Outer');
  return pos.join(' ');
}

// Position words captured separately by extractPosition() -- strip them from the
// part name so the title doesn't repeat them (mirrors extractPosition's set).
const POSITION_STRIP = /\b(front|fr|rear|rr|left|lh|driver|right|rh|passenger|upper|lower|inner|outer)\b/gi;
// Listing boilerplate that duplicates the deterministic "OEM Used" title suffix.
const BOILERPLATE_STRIP = /\b(used|oem|oe|genuine|original)\b/gi;
// Supplier-catalog noise unrelated to buyer search intent: production-break
// date-validity codes ("D >> - 30.09."), internal reference codes ("Pr:3l3"),
// LHD/RHD market markers, parenthetical asides, and "used for" catalog notes.
// Left uncleaned, this noise ate the character budget that the OEM part
// number and "OEM Used" suffix need, and buildTitle's old fallback
// (`substring(0, 77) + '...'`) silently dropped both entirely on overflow.
const CATALOG_NOISE_STRIP = [
  /\b(?:Only|Also)?\s*To Be Used For\s*:.*$/gi,
  /\bD\s*(?:>>)?\s*-?\s*\d{1,2}\.\d{1,2}\.\s*(?:>>)?\s*(?:-\s*\d{1,2}\.\d{1,2}\.)?/gi,
  /\bPr\s*:\s*\w+\b/gi,
  /\b[LR]hd\b/gi,
  /\([^)]*\)/g,
];

function cleanPartName(desc, make, model) {
  // Strip VIN, year, make, model, position words, and OEM/Used boilerplate so
  // the remaining text is just the part type (e.g. "Intercooler Support
  // Bracket"). Model + position + "OEM Used" are added by the title template
  // separately; leaving them here duplicated them in the title.
  let name = String(desc || '');
  name = name.replace(/\b[A-HJ-NPR-Z0-9]{17}\b/gi, ''); // VIN
  name = name.replace(/\bVIN\s*[:.]?\s*/gi, '');
  for (const pattern of CATALOG_NOISE_STRIP) {
    name = name.replace(pattern, ' ');
  }
  name = name.replace(/\b(19|20)\d{2}\b/g, ''); // year
  if (make) {
    const mk = make.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    name = name.replace(new RegExp('\\b' + mk + '\\b', 'gi'), '');
  }
  if (model) {
    const md = String(model).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (md) name = name.replace(new RegExp('\\b' + md + '\\b', 'gi'), '');
  }
  name = name.replace(POSITION_STRIP, ' ');
  name = name.replace(BOILERPLATE_STRIP, ' ');
  // Normalize whitespace before the trailing-digit check below — an earlier
  // replacement (e.g. stripping "Pr:3l3") can leave trailing spaces after a
  // lone quantity digit, which would otherwise block the \d+$ end anchor.
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/\s+\d+$/, ''); // trailing lone quantity/item-count digit(s)
  name = name.replace(/[,\-]+$/g, '').trim();
  name = name.replace(/\s+/g, ' ').trim();
  return name;
}

// ── Category resolution — deterministic keyword lookup, no live API calls ──
// Sources: ebay_category_mappings DB table (active rows) + the corrected
// CATEGORY_KEYWORD_ROWS in backend/src/channels/ebay/ebay-german-listing.util.ts
// (IDs verified live via getCategorySuggestions on 2026-07-13). Falls back to
// 9886 "Other Car & Truck Parts & Accessories" — a confirmed-valid generic
// leaf — for anything unmatched, so no row ever needs the live Taxonomy API.
const CATEGORY_KEYWORD_ROWS = [
  { kw: ['dashboard', 'dash panel', 'instrument panel', 'dash trim', 'dash bezel'], id: '262191', name: 'Dash Panels' },
  { kw: ['armrest', 'door armrest', 'inner panel', 'door finisher'], id: '33696', name: 'Door Panels' },
  { kw: ['interior door', 'door moulding', 'door molding', 'door trim'], id: '33696', name: 'Door Panels' },
  { kw: ['exterior door panel', 'door skin', 'door shell', 'exterior door'], id: '179850', name: 'Doors & Door Skins' },
  { kw: ['complete door', 'door assembly', 'driver door', "driver's door"], id: '179850', name: 'Doors & Door Skins' },
  { kw: ['door handle', 'handle strip'], id: '179851', name: 'Door Handles' },
  { kw: ['window regulator', 'window lifter', 'window motor'], id: '33706', name: 'Window Motors & Regulators' },
  { kw: ['mirror', 'side mirror', 'rearview'], id: '262161', name: 'Mirror Assemblies' },
  { kw: ['headlight', 'headlamp'], id: '33710', name: 'Headlight Assemblies' },
  { kw: ['center console', 'armrest console'], id: '262189', name: 'Center & Overhead Console Parts' },
  { kw: ['radiator', 'support radiator'], id: '33602', name: 'Radiators' },
  { kw: ['fastener', 'hardware', 'bolt', 'screw', 'nut', 'clip', 'rivet'], id: '174907', name: 'Nuts, Bolts & Fasteners' },
  { kw: ['brake caliper', 'caliper', 'disc brake caliper'], id: '33563', name: 'Brake Calipers' },
  { kw: ['brake pad', 'brake shoe', 'disc pad'], id: '33564', name: 'Brake Pads & Shoes' },
  { kw: ['control arm', 'suspension arm', 'lower control arm', 'upper control arm'], id: '177707', name: 'Control Arms & Parts' },
  { kw: ['alternator', 'generator', 'charging'], id: '33603', name: 'Alternators & Generators' },
  { kw: ['wheel hub', 'hub bearing', 'hub assembly'], id: '33573', name: 'Wheel Hubs & Bearings' },
  { kw: ['sensor', 'oxygen sensor', 'speed sensor', 'abs sensor'], id: '33555', name: 'Sensors' },
  { kw: ['ignition coil', 'coil pack'], id: '33596', name: 'Ignition Coils' },
  { kw: ['shock', 'strut', 'shock absorber', 'dampener'], id: '33571', name: 'Shock Absorbers' },
  { kw: ['starter', 'starter motor'], id: '33577', name: 'Starters' },
  { kw: ['water pump', 'coolant pump'], id: '33612', name: 'Water Pumps' },
  { kw: ['catalytic converter', 'cat converter'], id: '43961', name: 'Catalytic Converters' },
  { kw: ['turbo', 'turbocharger', 'turbo charger'], id: '174044', name: 'Turbochargers & Parts' },
];
const FALLBACK_CATEGORY = { id: '9886', name: 'Other Car & Truck Parts & Accessories' };

function resolveCategory(partName, rawDesc) {
  const text = `${partName || ''} ${rawDesc || ''}`.toLowerCase();
  let best = null;
  for (const row of CATEGORY_KEYWORD_ROWS) {
    const matchedKeyword = row.kw.find((kw) => text.includes(kw));
    if (matchedKeyword && (!best || matchedKeyword.length > best.kwLen)) {
      best = { id: row.id, name: row.name, kwLen: matchedKeyword.length };
    }
  }
  return best ? { id: best.id, name: best.name } : FALLBACK_CATEGORY;
}

// Conservative abbreviations for common overflow terms in automotive part
// names, tried before touching year/make/model/position/OEM# — applied only
// when the full title doesn't fit, so normal short titles stay plain English.
const PART_NAME_ABBREVIATIONS = [
  [/\bAssembly\b/gi, 'Asm'],
  [/\bWithout\b/gi, 'w/o'],
  [/\bRegulator\b/gi, 'Reg'],
  [/\bReinforcement\b/gi, 'Reinf'],
  [/\bAdjustment\b/gi, 'Adj'],
  [/\bConvenience\b/gi, 'Conv'],
  [/\bOccupied\b/gi, 'Occ'],
  [/\bSupply\b/gi, 'Sply'],
  [/\bTransverse\b/gi, 'Trans'],
  [/\bManual\b/gi, 'Man'],
  [/\bPassenger\b/gi, 'Pass'],
  [/\bAdhesive\b/gi, 'Adh'],
  [/\bInsulation\b/gi, 'Insul'],
  [/\bSectional Part\b/gi, 'Section'],
  [/\bControl Unit\b/gi, 'Ctrl Unit'],
];

function abbreviatePartName(name) {
  let s = name;
  for (const [pattern, replacement] of PART_NAME_ABBREVIATIONS) {
    s = s.replace(pattern, replacement);
  }
  return s.replace(/\s+/g, ' ').trim();
}

function truncateAtWord(text, maxLength) {
  const s = String(text || '').trim();
  if (maxLength <= 0) return '';
  if (s.length <= maxLength) return s;
  const cut = s.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  return lastSpace > maxLength * 0.5 ? cut.slice(0, lastSpace).trim() : cut.trim();
}

// ── Title building per eBay guidelines ──
// Template: [Year Range] [Make] [Model] [Position] [Part Name] [OEM Part#] OEM Used
//
// year/make/model/position and the OEM part number anchor buyer search and
// are never dropped or truncated. When the full title overflows 80 chars,
// only the part name degrades — first via the abbreviation dictionary, then
// (if still over budget) truncated at a word boundary to whatever room is
// left. This replaces the old `substring(0, 77) + '...'` fallback, which
// blindly sliced the *whole* assembled title and silently dropped the OEM
// number and "OEM Used" suffix on any sufficiently long part description.
function buildTitle(vehicle, partName, partNumber, position) {
  const SUFFIX = 'OEM Used';
  const fixed = [vehicle.year, vehicle.make, vehicle.model, position]
    .map((v) => (v ? stripTitleSpecialChars(String(v).trim()) : ''))
    .filter(Boolean);
  const oem = partNumber ? stripTitleSpecialChars(String(partNumber).trim()) : '';

  const compose = (name, includeSuffix) => {
    const core = [...fixed, name, oem].filter(Boolean).join(' ');
    return includeSuffix && core ? `${core} ${SUFFIX}` : core;
  };

  let name = partName ? stripTitleSpecialChars(titleCase(partName)) : '';

  let title = compose(name, true);
  if (title.length <= 80) return title;

  if (name) {
    name = abbreviatePartName(name);
    title = compose(name, true);
    if (title.length <= 80) return title;
  }

  const fixedCore = [...fixed, oem].filter(Boolean).join(' ');
  const separator = fixedCore ? 1 : 0;
  const suffixLen = SUFFIX.length + 1;

  const budgetWithSuffix = 80 - fixedCore.length - separator - suffixLen;
  if (name && budgetWithSuffix > 0) {
    const truncated = truncateAtWord(name, budgetWithSuffix);
    if (truncated) {
      const candidate = compose(truncated, true);
      if (candidate.length <= 80) return candidate;
    }
  }

  const budgetNoSuffix = 80 - fixedCore.length - separator;
  if (name && budgetNoSuffix > 0) {
    const truncated = truncateAtWord(name, budgetNoSuffix);
    if (truncated) return compose(truncated, false);
  }

  // No room even for a sliver of the part name — drop it as an absolute last
  // resort so essentials (year/make/model/position/OEM#) still publish.
  title = compose('', true);
  if (title.length <= 80) return title;
  title = compose('', false);
  if (title.length <= 80) return title;
  return truncateAtWord(fixedCore, 80);
}

// ── HTML Description builder — minimal inline-styled, no CSS bloat ──
// HTML Description builder. Takes the AI-enhanced description text
// directly. Deliberately no fitment/compatibility table here -- compatibility
// is fully populated as separate eBay Item Compatibility rows in the output
// (see below), not duplicated into the listing description.
function buildDescriptionHtml(descriptionText) {
  return `<div style="font-family:Arial,sans-serif;max-width:800px;margin:auto"><h2 style="background:#222;color:#fff;padding:10px;text-align:center">Product Information</h2><div style="padding:10px;border:1px solid #ddd;background:#f9f9f9"><p>${descriptionText}</p></div><div style="margin-top:10px"><b>Payment:</b> Online payment via eBay checkout.<br><b>Shipping:</b> Worldwide via DHL, FedEx or Aramex.<br><b>Returns:</b> 14-day returns accepted. Buyer pays return shipping.<br><b>Handling:</b> Ships within 3 business days.<br><b>International:</b> Import duties/taxes are buyer's responsibility.</div></div>`;
}

// ── MVL Database via pg — donor-year-scoped ──
async function queryMvl(vehicleMake, vehicleModel, donorYear) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    host: process.env.DB_HOST || 'postgres',
    port: parseInt(process.env.DB_PORT || '5432'),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
    database: process.env.DB_NAME || 'listingpro',
  });
  try {
    if (!vehicleMake) return [];
    // Find canonical make
    const makeRes = await pool.query(
      `SELECT DISTINCT make FROM ebay_mvl_entries WHERE marketplace = $1 AND make ILIKE $2 LIMIT 5`,
      ['US', vehicleMake],
    );
    if (makeRes.rows.length === 0) return [];
    const canonicalMake = makeRes.rows[0].make;

    if (!vehicleModel) return [];

    // Normalize model for matching: remove spaces, lowercase
    const normModel = vehicleModel.replace(/\s+/g, '').toLowerCase();

    // Try exact model match first (e.g., "TT" = "TT", "740Li" = "740Li", "IS250" = "IS250")
    let modelRes = await pool.query(
      `SELECT DISTINCT model FROM ebay_mvl_entries WHERE marketplace = $1 AND make = $2 AND LOWER(REPLACE(model, ' ', '')) = $3 LIMIT 5`,
      ['US', canonicalMake, normModel],
    );

    // Fallback: fuzzy ILIKE match
    if (modelRes.rows.length === 0) {
      modelRes = await pool.query(
        `SELECT DISTINCT model FROM ebay_mvl_entries WHERE marketplace = $1 AND make = $2 AND model ILIKE $3 LIMIT 5`,
        ['US', canonicalMake, `%${vehicleModel}%`],
      );
    }
    // Fallback: try partial model (e.g., "740Li" → try "740")
    if (modelRes.rows.length === 0 && normModel.length > 3) {
      const shorter = normModel.slice(0, Math.ceil(normModel.length * 0.6));
      modelRes = await pool.query(
        `SELECT DISTINCT model FROM ebay_mvl_entries WHERE marketplace = $1 AND make = $2 AND LOWER(REPLACE(model, ' ', '')) LIKE $3 LIMIT 5`,
        ['US', canonicalMake, `%${shorter}%`],
      );
    }
    if (modelRes.rows.length === 0) return [];
    const canonicalModel = modelRes.rows[0].model;

    // Get ALL entries for this make+model
    const allEntries = await pool.query(
      `SELECT DISTINCT year, trim, engine, submodel, display_name, epid FROM ebay_mvl_entries WHERE marketplace = $1 AND make = $2 AND model = $3 ORDER BY year`,
      ['US', canonicalMake, canonicalModel],
    );
    const all = allEntries.rows.map((r) => ({
      year: r.year, make: canonicalMake, model: canonicalModel,
      trim: r.trim || '', engine: r.engine || '', submodel: r.submodel || '',
      display_name: r.display_name || '', epid: r.epid || '',
    }));

    // NEVER return the full make/model history when donor year is missing —
    // that produced "1980-2027 Volkswagen Jetta" dumps (entire MVL table).
    const { scopeMvlRowsByDonorYear } = await import('./lib/mvl-donor-scope.mjs');
    const scoped = scopeMvlRowsByDonorYear(all, donorYear);
    if (!scoped.scoped || scoped.rows.length === 0) {
      console.warn(
        `MVL scope refused full dump for ${canonicalMake}/${canonicalModel}: reason=${scoped.reason} donorYear=${donorYear ?? 'none'} unscopedCandidates=${all.length}`,
      );
      return [];
    }
    console.log(
      `MVL scoped ${scoped.rows.length}/${all.length} rows for ${canonicalMake}/${canonicalModel} (${scoped.reason}, donorYear=${donorYear})`,
    );
    return scoped.rows;
  } finally {
    await pool.end();
  }
}

// ── Build compatibility string for eBay File Exchange — limit to 20 entries per cell ──
// AI description enhancement -- title year/make/model/OEM stay fully
// deterministic; Position + Part Name are refined via Gemini Flash Lite
// (see resolvePositionPartNamesBatch) with regex heuristics as fallback;
// AI is also used to polish the listing description text.
const AI_MODEL = process.env.PIPELINE_DESCRIPTION_AI_MODEL || process.env.OPENAI_CHAT_MODEL || 'openai/gpt-4o-mini';
const AI_BASE_URL = process.env.OPENAI_BASE_URL || 'https://openrouter.ai/api/v1';
const AI_CONCURRENCY = Math.max(1, Number(process.env.PIPELINE_AI_CONCURRENCY || '5') || 5);

let _openai = null;
function getOpenAI() {
  if (_openai) return _openai;
  if (!process.env.OPENAI_API_KEY) return null;
  _openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    baseURL: AI_BASE_URL,
    defaultHeaders: { 'HTTP-Referer': 'https://realtrackapp.com', 'X-Title': 'RealTrackApp' },
  });
  return _openai;
}

function fallbackDescription(partName, partNumber, vehicle) {
  return `Used OEM ${titleCase(partName || '')} for ${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}. ${partNumber ? 'Part number ' + partNumber + '.' : ''} Please verify compatibility before purchasing.`;
}

async function enhanceDescription(rawDesc, partName, partNumber, vehicle) {
  const fallback = fallbackDescription(partName, partNumber, vehicle);
  const client = getOpenAI();
  if (!client) return { text: fallback, aiUsed: false };
  try {
    const resp = await client.chat.completions.create({
      model: AI_MODEL,
      messages: [
        {
          role: 'system',
          content:
            'You write concise, professional eBay used-auto-parts listing descriptions. 2-3 sentences, plain text (no markdown, no HTML). Do not invent specs not present in the input. Do not include a fitment/compatibility list -- that is provided separately. Mention it is a used OEM part.',
        },
        {
          role: 'user',
          content: `Part: ${partName || 'auto part'}\nOEM part number: ${partNumber || 'n/a'}\nVehicle: ${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}\nSupplier description: ${rawDesc || 'n/a'}`,
        },
      ],
      max_tokens: 150,
      temperature: 0.4,
    });
    const text = resp.choices?.[0]?.message?.content?.trim();
    return text ? { text, aiUsed: true } : { text: fallback, aiUsed: false };
  } catch (err) {
    console.log(`AI description enhancement failed for "${partName}": ${err.message} -- using fallback`);
    return { text: fallback, aiUsed: false };
  }
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

// ── Main ──
async function main() {
  progress('vin_decode', { message: 'fast-mode: skipping VIN decode' });
  await sleep(100);
  progress('category_mapping', { message: 'fast-mode: skipping category mapping' });
  await sleep(100);
  progress('enrichment', { message: 'Starting fast enrichment pipeline' });

  // 1. Parse input XLSX — skip Excel-hidden rows (soft-deleted / Hide Rows).
  // SheetJS still returns hidden row cell values; operators who "deleted" rows
  // via hide or filter-hide leave them in the file and we must not import them.
  console.log(`Reading input: ${INPUT}`);
  const wb = readUploadWorkbook(XLSX, INPUT);
  const sheetName = wb.SheetNames.find((n) => !/instruction/i.test(n)) || wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const allRows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
  const rowMeta = ws['!rows'] || [];
  let hiddenDataRows = 0;
  const rawRows = allRows.filter((row, index) => {
    if (!rowMeta[index]?.hidden) return true;
    const hasData = Array.isArray(row) && row.some((c) => String(c ?? '').trim() !== '');
    if (hasData) hiddenDataRows++;
    return false;
  });
  console.log(
    `Sheet: ${sheetName}, ${rawRows.length} visible rows` +
      (hiddenDataRows > 0 ? ` (skipped ${hiddenDataRows} Excel-hidden data row(s))` : ''),
  );
  if (hiddenDataRows > 0) {
    progress('enrichment', {
      message: `Skipped ${hiddenDataRows} Excel-hidden row(s); using visible rows only`,
      hiddenRowsSkipped: hiddenDataRows,
    });
  }

  // Find data start (GridX format has info row at 0, headers at 1, data at 2+)
  let headerIdx = -1;
  for (let i = 0; i < Math.min(5, rawRows.length); i++) {
    const row = rawRows[i];
    if (row && row.some((c) => /part\s*number/i.test(String(c)))) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) {
    // Try less strict match
    for (let i = 0; i < Math.min(5, rawRows.length); i++) {
      const row = rawRows[i];
      if (row && row.some((c) => /part/i.test(String(c)))) {
        headerIdx = i;
        break;
      }
    }
  }
  if (headerIdx === -1) {
    console.error('Could not find header row');
    process.exit(1);
  }

  const headers = rawRows[headerIdx].map((h) => String(h ?? '').trim());
  console.log('Headers:', headers.join(', '));

  // Canonical GridX Connect column order (vin-export / vin-db-export / template).
  // Used when the header row is missing distinct names (e.g. every cell is
  // "Part Number" after a bad Excel copy/paste) so price/images are not dropped.
  const GRIDX_POSITIONAL = {
    partnumber: 0,
    price: 1,
    quantity: 2,
    vehiclemake: 3,
    description: 4,
    imageurls: 5,
    sku: 6,
    weightmajor: 7,
  };

  const uniqueHeaders = new Set(
    headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean),
  );
  const looksLikeGridx =
    /gridx/i.test(String(rawRows[0]?.[0] ?? '')) ||
    /gridx/i.test(String(rawRows[0]?.[1] ?? ''));
  const headersCorrupted =
    headers.filter(Boolean).length >= 4 && uniqueHeaders.size <= 2;

  const colIdx = (name) => {
    const norm = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    return headers.findIndex((h) =>
      h
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .includes(norm),
    );
  };

  const resolveCol = (name, aliases = []) => {
    for (const key of [name, ...aliases]) {
      const idx = colIdx(key);
      if (idx >= 0) return idx;
    }
    if ((looksLikeGridx || headersCorrupted) && GRIDX_POSITIONAL[name] != null) {
      return GRIDX_POSITIONAL[name];
    }
    return -1;
  };

  if (headersCorrupted) {
    console.warn(
      'WARNING: GridX header row looks corrupted (duplicate/missing column names). ' +
        'Falling back to standard GridX positional columns: ' +
        'Part Number, Price, Quantity, Vehicle Make, Description, Image URLs, SKU, Weight Major',
    );
  }

  const isDriveSheet = headers.includes('Drive Folder');
  const iPartNum = resolveCol('partnumber', ['part']);
  const iPrice = resolveCol('price');
  const iQty = resolveCol('quantity');
  const iMake = resolveCol('vehiclemake', ['make']);
  const iDesc = resolveCol('description');
  const iImages = resolveCol('imageurls', ['image']);
  const iSku = resolveCol('sku');
  const iWeight = headersCorrupted ? GRIDX_POSITIONAL.weightmajor : weightColumn(headers);

  console.log(`Column indices: PartNum=${iPartNum} Price=${iPrice} Qty=${iQty} Make=${iMake} Desc=${iDesc} Images=${iImages} SKU=${iSku}`);

  // 2. Parse vehicle info from filename
  const originalFilename = process.env.PIPELINE_ORIGINAL_FILENAME || path.basename(INPUT);
  const vehicleInfo = extractVehicleFromFilename(originalFilename);
  console.log(`Vehicle from filename: year=${vehicleInfo.year} make=${vehicleInfo.make} model=${vehicleInfo.model} vin=${vehicleInfo.vin}`);

  // 3. Parse parts from data rows
  const parts = [];
  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (!row || row.length === 0) continue;

    // eBay File Exchange treats "C:Manufacturer Part Number" as a single
    // token — a raw supplier value with embedded spaces (e.g. "AB 123 456")
    // gets rejected/mismatched on import, so spaces are stripped once here at
    // the source; every downstream use (title, compatibility, output CSV
    // columns) inherits the clean value.
    const partNumber = clean(row[iPartNum]).replace(/\s+/g, '');
    if (!partNumber) continue;

    const rawDesc = clean(row[iDesc]);
    const price = amount(row[iPrice]);
    const quantity = parseInt(clean(row[iQty])) || CONFIG.defaultQuantity;
    const make = clean(row[iMake]) || vehicleInfo.make || '';
    // Stickers are upper case; a SKU typed in an Image Drive sheet may not be.
    const typedSku = cleanSku(row[iSku]) || '';
    const sku = isDriveSheet ? typedSku.toUpperCase() : typedSku;
    const imageUrls = clean(row[iImages])
      .split(/[\n|]/)
      .map((u) => u.trim())
      .filter(Boolean);

    // Extract position from description
    const position = extractPosition(rawDesc);
    // Clean part name from description
    const partName = cleanPartName(rawDesc, make || vehicleInfo.make, vehicleInfo.model);

    parts.push({
      partNumber,
      rawDesc,
      price,
      quantity,
      make: titleCase(make || vehicleInfo.make || ''),
      rawMake: make || vehicleInfo.make || '',
      sku,
      imageUrls,
      position,
      partName,
      year: vehicleInfo.year,
      model: vehicleInfo.model,
      vin: vehicleInfo.vin,
      weight: clean(row[iWeight]) || '',
      inputRow: i,
    });
  }

  console.log(`Parsed ${parts.length} parts from input`);
  console.log(
    `Shipping policy by weight: ${CONFIG.shippingByKg.length ? parts.filter((p) => parseWeightKg(p.weight)).length : 0} rows, the upload's own policy: the rest`,
  );
  progress('enrichment', { processed: 0, total: parts.length });

  // Determine the donor make. The sheet's "Vehicle Make" column is
  // authoritative (present on every real inventory sheet); the filename is a
  // fallback. This is what makes coverage work for ANY make, not just the ones
  // in MAKE_ALIASES — MVL's queryMvl canonicalizes it via ILIKE.
  const donorMake = parts[0]?.rawMake || vehicleInfo.make || '';

  // If the filename didn't yield model/year, derive them from row descriptions
  // using the donor make (descriptions are "YEAR MAKE MODEL <part>"). Scan
  // several rows — the first data row is sometimes noise / missing a year.
  if ((!vehicleInfo.model || !vehicleInfo.year) && parts.length > 0) {
    for (const p of parts.slice(0, 25)) {
      const ex = extractModelYear(p.rawDesc || '', donorMake);
      if (!vehicleInfo.model && ex.model) {
        vehicleInfo.model = ex.model;
        console.log(`Extracted model from description: ${ex.model}`);
      }
      if (!vehicleInfo.year && ex.year) {
        vehicleInfo.year = ex.year;
        console.log(`Extracted year from description: ${ex.year}`);
      }
      if (vehicleInfo.model && vehicleInfo.year) break;
    }
  }

  // 3b. VIN decode fallback — when model is still missing and we have a VIN,
  // try NHTSA vPIC API (works for US-market VINs) then VIN pattern matching.
  if (!vehicleInfo.model && vehicleInfo.vin) {
    console.log(`Model still missing; attempting VIN decode for ${vehicleInfo.vin}...`);
    try {
      const resp = await fetch(
        `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVin/${vehicleInfo.vin}?format=json`,
        { signal: AbortSignal.timeout(10000) },
      );
      if (resp.ok) {
        const nhtsa = await resp.json();
        const results = nhtsa.Results || [];
        const getVal = (varName) => {
          const r = results.find((x) => x.Variable === varName);
          return r?.Value && r.Value !== null ? String(r.Value).trim() : '';
        };
        const nhtsaMake = getVal('Make');
        const nhtsaModel = getVal('Model');
        const nhtsaYear = getVal('Model Year');
        if (nhtsaModel && !['not applicable', 'n/a'].includes(nhtsaModel.toLowerCase())) {
          vehicleInfo.model = nhtsaModel;
          console.log(`VIN decode (NHTSA): model=${nhtsaModel}`);
        }
        if (nhtsaMake && !vehicleInfo.make) {
          vehicleInfo.make = nhtsaMake;
        }
        if (nhtsaYear && !vehicleInfo.year) {
          vehicleInfo.year = parseInt(nhtsaYear);
        }
      }
    } catch (err) {
      console.log(`NHTSA VIN decode failed: ${err.message}`);
    }

    // Fallback: VIN pattern matching for common makes when NHTSA didn't help
    if (!vehicleInfo.model) {
      const vinModel = decodeVinPattern(vehicleInfo.vin);
      if (vinModel) {
        vehicleInfo.model = vinModel;
        console.log(`VIN pattern match: model=${vinModel}`);
      }
    }

    if (!vehicleInfo.model) {
      console.warn(`VIN decode could not determine model for ${vehicleInfo.vin} — compatibility rows will be empty`);
    }
  }

  if (!vehicleInfo.year) {
    console.warn(
      'No donor year resolved (filename/descriptions) — MVL fitment will be empty rather than dumping the full make/model history. Titles will omit a fabricated year range.',
    );
  }

  // 4. MVL lookup for fitment
  console.log('Querying MVL for vehicle fitment...');
  let allFitments = [];
  try {
    allFitments = await queryMvl(
      donorMake,
      vehicleInfo.model || '',
      vehicleInfo.year,
    );
    console.log(`MVL returned ${allFitments.length} fitment entries`);
  } catch (err) {
    console.log(`MVL query failed: ${err.message}`);
  }

  // Build year range from scoped MVL data only — never invent a multi-decade range.
  const { yearRangeFromRows } = await import('./lib/mvl-donor-scope.mjs');
  const yearRange = yearRangeFromRows(allFitments, vehicleInfo.year);
  // Use MVL canonical model name when available
  const mvlModel = allFitments.length > 0 ? allFitments[0].model : (vehicleInfo.model || '');
  const mvlMake = allFitments.length > 0 ? allFitments[0].make : (vehicleInfo.make || '');
  console.log(`MVL year range: ${yearRange || '(none)'}, make=${mvlMake}, model=${mvlModel}, fitment entries=${allFitments.length}`);

  // 5a. Gemini Flash Lite batch: refine Position + Part Name only.
  // Year / Make / Model / OEM / "OEM Used" stay deterministic in buildTitle().
  const { resolvePositionPartNamesBatch } = await import(
    './lib/title-position-part-name.mjs'
  );
  const titleSlotClient = getOpenAI();
  console.log(
    `Resolving position/partName via Gemini for ${parts.length} parts (model=${process.env.PIPELINE_TITLE_SLOT_MODEL || 'google/gemini-3.1-flash-lite'})...`,
  );
  const titleSlots = await resolvePositionPartNamesBatch({
    items: parts.map((p, idx) => ({
      id: String(idx),
      rawDesc: p.rawDesc,
      partNumber: p.partNumber,
      make: titleCase(mvlMake || p.make),
      model: mvlModel || p.model,
      year: yearRange || p.year || '',
      fallbackPosition: p.position,
      fallbackPartName: p.partName,
    })),
    client: titleSlotClient,
    options: { mapWithConcurrency },
  });
  let geminiSlotCount = 0;
  for (let i = 0; i < parts.length; i++) {
    const slot = titleSlots.get(String(i));
    if (!slot) continue;
    if (slot.position) parts[i].position = slot.position;
    if (slot.partName) parts[i].partName = slot.partName;
    if (slot.source === 'gemini') geminiSlotCount++;
  }
  console.log(
    `Title slots: ${geminiSlotCount}/${parts.length} from Gemini, ${parts.length - geminiSlotCount} heuristic fallback`,
  );

  // 5. Build deterministic titles using MVL data (year always comes from MVL's
  // donor-year-scoped range, never guessed) + Gemini Position/Part Name when available
  for (const p of parts) {
    p.title = buildTitle(
      { year: yearRange, make: titleCase(mvlMake || p.make), model: mvlModel || p.model },
      p.partName,
      p.partNumber,
      p.position,
    );
    p.fitmentYearRange = yearRange;
  }

  // 6. AI-enhanced descriptions ─ title/category/compatibility remain deterministic;
  // AI only polishes the description text, grounded in the supplier's own description.
  console.log(`Enhancing ${parts.length} descriptions via AI (model=${AI_MODEL}, concurrency=${AI_CONCURRENCY})...`);
  let aiEnhancedCount = 0;
  let processedCount = 0;
  await mapWithConcurrency(parts, AI_CONCURRENCY, async (p) => {
    const vehicle = { year: yearRange, make: titleCase(mvlMake || p.make), model: mvlModel || p.model };
    const { text, aiUsed } = await enhanceDescription(p.rawDesc, p.partName, p.partNumber, vehicle);
    if (aiUsed) aiEnhancedCount++;
    p.descriptionHtml = buildDescriptionHtml(text);
    processedCount++;
    if (processedCount % 25 === 0 || processedCount === parts.length) {
      progress('enrichment', { processed: processedCount, total: parts.length });
    }
  });
  console.log(`AI-enhanced ${aiEnhancedCount}/${parts.length} descriptions (${parts.length - aiEnhancedCount} used fallback template)`);

  // 7. Generate output XLSX
  progress('output_generation', { message: 'Generating US-Motors output' });
  // Hardcoded headers matching what saveToCatalog parser expects — minimal, no unused columns
  const templateHeaders = [
    '*Action(SiteID=eBayMotors|Country=US|Currency=USD|Version=1193)',
    'Custom label (SKU)', 'Category ID', 'Category Name', 'Title', 'P:UPC',
    'Start price', 'Quantity', 'Condition ID', 'Description', 'Format', 'Duration',
    'Best Offer Enabled', 'Immediate pay required', 'Location', 'Max dispatch time',
    'Returns accepted option', 'Returns within option', 'Refund option',
    'Return shipping cost paid by', 'Shipping profile name', 'Return profile name',
    'Payment profile name', 'C:Brand', 'C:Type', 'C:Manufacturer Part Number',
    'C:OE/OEM Part Number', 'C:Placement on Vehicle', 'C:Fitment Type', 'C:Warranty',
    'C:Material', 'C:Country/Region of Manufacture', 'PicURL',
    'AdditionalPicURL', 'AdditionalPicURL1', 'AdditionalPicURL2', 'AdditionalPicURL3',
    'AdditionalPicURL4', 'AdditionalPicURL5', 'AdditionalPicURL6', 'AdditionalPicURL7',
    'AdditionalPicURL8', 'AdditionalPicURL9', 'AdditionalPicURL10', 'AdditionalPicURL11',
    'AdditionalPicURL12', 'AdditionalPicURL13', 'AdditionalPicURL14', 'AdditionalPicURL15',
    'AdditionalPicURL16', 'AdditionalPicURL17', 'AdditionalPicURL18', 'AdditionalPicURL19',
    'AdditionalPicURL20', 'AdditionalPicURL21', 'AdditionalPicURL22',
    'Relationship', 'Relationship details',
  ];

  // Stream rows straight to the CSV to bound peak memory: a large donor file
  // is 1000+ parts x dozens of MVL fitments = tens of thousands of rows, and
  // building the whole array + one giant joined string risks OOM in the
  // memory-capped container.
  const today = new Date().toISOString().split('T')[0];
  const iRelationship = templateHeaders.indexOf('Relationship');
  const iRelationshipDetails = templateHeaders.indexOf('Relationship details');

  const serializeRow = (row) =>
    row
      .map((cell) => {
        if (cell == null) return '';
        const s = String(cell);
        if (s.includes(',') || s.includes('"') || s.includes('\n'))
          return '"' + s.replace(/"/g, '""') + '"';
        return s;
      })
      .join(',');

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const outFile = path.join(OUTPUT_DIR, `US-Motors-Listings-${today}.csv`);
  const fd = fs.openSync(outFile, 'w');
  let writeBuffer = '';
  let firstLine = true;
  const writeRow = (row) => {
    writeBuffer += (firstLine ? '' : '\n') + serializeRow(row);
    firstLine = false;
    if (writeBuffer.length > 1 << 20) {
      fs.writeSync(fd, writeBuffer);
      writeBuffer = '';
    }
  };

  writeRow(['#INFO', `Created=${Date.now()}`, null, null, null, null, ' Indicates missing required fields']);
  writeRow(['#INFO', 'Version=1.0', null, 'Template=fx_multi_category_template_EBAY_MOTOR', null, null, ' Indicates missing recommended field']);
  writeRow(['#INFO']);
  writeRow(templateHeaders);

  for (const p of parts) {
    const row = new Array(templateHeaders.length).fill(null);
    const set = (colName, value) => {
      const idx = templateHeaders.findIndex((h) => h === colName || (typeof h === 'string' && h.toLowerCase() === colName.toLowerCase()));
      if (idx >= 0 && value !== undefined && value !== null && value !== '') row[idx] = value;
    };

    set('*Action(SiteID=eBayMotors|Country=US|Currency=USD|Version=1193)', 'Add');
    set('Custom label (SKU)', p.sku);
    const cat = resolveCategory(p.partName, p.rawDesc);
    set('Category ID', cat.id);
    set('Category Name', cat.name);
    set('Title', p.title);
    set('P:UPC', 'Does not apply');
    set('Start price', p.price);
    set('Quantity', p.quantity || CONFIG.defaultQuantity);
    set('Condition ID', CONFIG.defaultConditionId);
    set('Description', p.descriptionHtml);
    set('Format', CONFIG.defaultFormat);
    set('Duration', CONFIG.defaultDuration);
    set('Best Offer Enabled', 1);
    set('Immediate pay required', 1);
    set('Location', CONFIG.location);
    set('Max dispatch time', 3);
    set('Returns accepted option', 'ReturnsAccepted');
    set('Returns within option', 'Days_30');
    set('Refund option', 'MoneyBack');
    set('Return shipping cost paid by', 'Buyer');
    set(
      'Shipping profile name',
      rowShippingPolicy(p.weight, CONFIG.shippingByKg, CONFIG.shippingProfile),
    );
    set('Return profile name', CONFIG.returnProfile);
    set('Payment profile name', CONFIG.paymentProfile);
    set('C:Brand', p.make);
    set('C:Type', titleCase(p.partName));
    set('C:Manufacturer Part Number', p.partNumber);
    set('C:OE/OEM Part Number', p.partNumber);
    set('C:Placement on Vehicle', p.position || '');
    set('C:Fitment Type', 'Direct Replacement');
    set('C:Warranty', 'No Warranty');
    set('C:Country/Region of Manufacture', '');
    set('PicURL', p.imageUrls[0] || '');
    if (p.imageUrls.length > 1) set('AdditionalPicURL', p.imageUrls[1]);
    for (let i = 2; i < p.imageUrls.length && i < 24; i++) {
      set(`AdditionalPicURL${i - 1}`, p.imageUrls[i]);
    }
    set('fitment_year_range', p.fitmentYearRange);

    writeRow(row);

    // Fully populate eBay Item Compatibility -- one row per MVL fitment entry
    // (no cap), immediately following the product row per File Exchange format.
    for (const f of allFitments) {
      const compatRow = new Array(templateHeaders.length).fill(null);
      compatRow[iRelationship] = 'Compatibility';
      compatRow[iRelationshipDetails] =
        `Make=${f.make || ''}|Model=${f.model || ''}|Year=${f.year || ''}|Trim=${f.trim || ''}|Engine=${f.engine || ''}|Submodel=${f.submodel || ''}`;
      writeRow(compatRow);
    }
  }

  if (writeBuffer) fs.writeSync(fd, writeBuffer);
  fs.closeSync(fd);
  console.log(`Output: ${outFile} (${parts.length} listings, ${allFitments.length} fitment entries)`);

  // 8. Generate enrichment report
  const report = {
    jobId: JOB_ID,
    inputFile: path.basename(INPUT),
    inputParsedAt: new Date().toISOString(),
    totalInputParts: parts.length,
    totalAiEnriched: aiEnhancedCount,
    totalFallbackEnrichment: parts.length - aiEnhancedCount,
    totalListingsGenerated: parts.length,
    totalFitmentEntries: allFitments.length,
    yearRange: yearRange,
    enrichmentMode: 'fast-direct-ai-description',
    openai: { totalTokens: 0, defaultModel: AI_MODEL },
    categoryMapping: { categoryMode: 'default', apiMapped: 0, aiMapped: 0, fallbackMapped: parts.length },
    localization: { mode: 'fast-direct' },
    templatesGenerated: ['US-Motors'],
    errors: [],
  };
  const reportFile = path.join(OUTPUT_DIR, `enrichment-report-${today}.json`);
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log(`Report: ${reportFile}`);

  // Write empty AI run logs for compatibility
  const logFile = path.join(OUTPUT_DIR, 'ai-run-logs.json');
  fs.writeFileSync(logFile, JSON.stringify({ runs: [], mode: 'fast-direct' }));

  progress('output_generation', { message: 'Complete', processed: parts.length, total: parts.length });
  console.log('Pipeline complete.');
}

main().catch((err) => {
  console.error('Pipeline failed:', err.message);
  console.error(err.stack);
  process.exit(1);
});