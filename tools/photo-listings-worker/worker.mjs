#!/usr/bin/env node
/**
 * Photo listings worker (docs/architecture/PHOTO_LISTINGS.md).
 *
 * Started every few minutes by Windows Task Scheduler. Asks Omni Core for photo
 * folders to work on, reads the stickers, and lets Claude Code on this PC
 * describe parts that have no listing yet. With an empty queue it costs one
 * web request and no AI.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SIGNED_OUT,
  addMissing,
  cleanSku,
  knownItem,
  numbersFromCodes,
  photoBatches,
  photoSeries,
  planPause,
  planUse,
  readClaudeOutput,
  skusFromCodes,
  tidyItems,
  tidyVehicles,
} from './lib.mjs';
import { readPhoto } from './photos.mjs';
import { ENRICH, LABELS, VEHICLES } from './schemas.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.PHOTO_LISTINGS_HOME ?? path.join(HERE, 'data');
const config = {
  model: 'claude-haiku-5-5',
  effort: 'medium',
  /** Runs of Claude a day; the rest waits until tomorrow. */
  aiCallsPerDay: 300,
  /** Just under a multiple of the schedule's five minutes: the next run follows at once. */
  runMinutes: 53,
  /** Folders at a time. Claude is mostly waited for, so this sets the pace. */
  parallel: 8,
  /** Below this much free memory (MB) no further folder is started. */
  minFreeMemory: 1200,
  /** Share of the Claude plan's limits this may fill; the rest is the owner's. */
  planLimits: { fiveHour: 0.85, week: 0.9 },
  maxPhotos: 48,
  claude: 'claude',
  /** Arguments before the worker's own (used by the tests' stand-in). */
  claudeArgs: [],
  ...JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8')),
};
const STATE = path.join(DATA, 'state.json');
const LOCK = path.join(DATA, 'worker.lock');
const LOG = path.join(DATA, 'worker.log');

class StopRun extends Error {}

/** Why no further folder is started; shown on the Listings from photos page. */
let problem = null;
let lastUse = null;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stdout.write(line);
  if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2_000_000) {
    fs.renameSync(LOG, `${LOG}.old`);
  }
  fs.appendFileSync(LOG, line);
}

/** A server restart lasts under a minute; a finished answer must survive it. */
async function api(route, body) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call(route, body);
    } catch (err) {
      const down = !err.status || [502, 503, 504].includes(err.status);
      if (!down || attempt >= 8) throw err;
      await pause(15_000);
    }
  }
}

async function call(route, body) {
  const res = await fetch(`${config.server}/api/photo-listings/worker/${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  if (!res.ok) {
    const error = new Error(`${route}: ${res.status} ${text.replace(/<[^>]+>|\s+/g, ' ').slice(0, 300)}`);
    error.status = res.status;
    throw error;
  }
  return text ? JSON.parse(text) : null;
}

// ─── One run at a time ───────────────────────────────────────────

function takeLock() {
  try {
    fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    const pid = Number(fs.readFileSync(LOCK, 'utf8'));
    const age = Date.now() - fs.statSync(LOCK).mtimeMs;
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      // The process is gone: the PC was restarted mid-run.
    }
    if (alive && age < 3 * 3_600_000) return false;
    fs.writeFileSync(LOCK, String(process.pid));
    return true;
  }
}

function aiState() {
  const today = new Date().toISOString().slice(0, 10);
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    // First run.
  }
  return state.day === today ? state : { ...state, day: today, calls: 0 };
}

const saveState = (change) =>
  fs.writeFileSync(STATE, JSON.stringify({ ...aiState(), ...change }));

/**
 * After a run that found Claude signed out, ask it first: otherwise every run
 * would download the same photos again for nothing.
 */
function stillSignedOut() {
  if (!aiState().signedOut) return false;
  const { stdout } = spawnSync(config.claude, [...config.claudeArgs, 'auth', 'status'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
  const signedOut = /"loggedIn":\s*false/.test(stdout ?? '');
  if (!signedOut) saveState({ signedOut: false });
  return signedOut;
}

/** A pause for the plan's limits outlasts the run that noticed it. */
function stillPaused() {
  const { paused } = aiState();
  return paused?.until > Date.now() ? paused.reason : null;
}

// ─── Claude ──────────────────────────────────────────────────────

function runClaude(dir, promptFile, schema, tools) {
  const state = aiState();
  if (state.calls >= config.aiCallsPerDay) {
    throw new StopRun(`Daily limit of ${config.aiCallsPerDay} AI runs reached`);
  }
  saveState({ calls: state.calls + 1 });
  const args = [
    ...config.claudeArgs,
    '-p',
    'Follow the instructions in your system prompt for the folder you are in. Start with job.json.',
    '--system-prompt-file', path.join(HERE, 'prompts', promptFile),
    '--json-schema', JSON.stringify(schema),
    // Unlike plain JSON it also says how full the plan's limits are.
    '--output-format', 'stream-json', '--verbose',
    '--model', config.model,
    '--effort', config.effort,
    // Only these tools exist for it: it can look, not write or run anything.
    '--tools', tools,
    '--allowedTools', tools,
    '--strict-mcp-config',
    '--setting-sources', '',
    '--no-session-persistence',
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(config.claude, args, {
      cwd: dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    const timer = setTimeout(() => child.kill(), 10 * 60_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new StopRun(`Claude Code could not start: ${err.message}`));
    });
    child.on('close', () => {
      clearTimeout(timer);
      lastUse = planUse(out) ?? lastUse;
      const paused = planPause(planUse(out), config.planLimits);
      if (paused) {
        saveState({ paused });
        problem ??= paused.reason;
      }
      const { answer, error, kind } = readClaudeOutput(out);
      if (answer) return resolve(answer);
      if (kind === 'signed_out') saveState({ signedOut: true });
      return reject(kind === 'answer' ? new Error(error) : new StopRun(error));
    });
  });
}

// ─── What was read before ────────────────────────────────────────

const seenFile = (id) => path.join(DATA, 'seen', `${id}.json`);

function readSeen(id) {
  const empty = { codes: {}, skus: [], partNumbers: [], labelled: [] };
  try {
    return { ...empty, ...JSON.parse(fs.readFileSync(seenFile(id), 'utf8')) };
  } catch {
    return empty;
  }
}

function saveSeen(id, seen) {
  fs.mkdirSync(path.dirname(seenFile(id)), { recursive: true });
  fs.writeFileSync(seenFile(id), JSON.stringify(seen));
}

// ─── One folder ──────────────────────────────────────────────────

/** Opens photos of a folder, two at a time, and notes the codes on them. */
function photoOpener(folderName, wanted, dir, seen) {
  const opened = new Map();
  const open = async (list) => {
    const left = list.filter((p) => !opened.has(p.id));
    const next = async () => {
      for (let photo; (photo = left.shift()); ) {
        try {
          const read = await readPhoto(config.server, photo, wanted.indexOf(photo), dir);
          opened.set(photo.id, read);
          seen.codes[photo.id] = read.codes;
        } catch (err) {
          log(`${folderName}: ${err.message}`);
        }
      }
    };
    await Promise.all([next(), next()]);
    // The sticker may be on a missing one: better try again than guess.
    const missing = list.filter((p) => !opened.has(p.id)).length;
    if (!list.length || missing > (list.length - missing) / 3) {
      throw new Error(`${missing} photos could not be opened`);
    }
  };
  return { opened, open };
}

async function processFolder(job) {
  const dir = path.join(DATA, 'work', job.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    // What an earlier look at this folder read, so photos that were added later
    // do not make us read the others again.
    const seen = readSeen(job.id);
    const wanted = job.photos.slice(0, config.maxPhotos);
    const { opened, open } = photoOpener(job.folderName, wanted, dir, seen);
    const fresh = wanted.filter((p) => !seen.codes[p.id]);
    if (fresh.length || !wanted.length) await open(fresh);
    const allIds = job.photos.map((p) => p.id);
    const codes = wanted.map((p) => ({ codes: seen.codes[p.id] ?? [] }));

    // 1. Which items? Codes first, then what was read or known before.
    let skus = [...new Set([...skusFromCodes(codes), ...seen.skus])];
    if (!skus.length && job.knownSkus.length === 1) skus = job.knownSkus;
    let partNumbers = [...new Set([...numbersFromCodes(codes), ...seen.partNumbers])];
    const ask = (market) =>
      api(`jobs/${job.id}/lookup`, {
        claimToken: job.claimToken,
        skus: skus.slice(0, 10),
        partNumbers: partNumbers.slice(0, 10),
        market,
      });
    // Items an uploaded sheet names are described again, listed or not; a sheet
    // that names SKUs leaves the other items of the folder alone.
    const sheet = job.sheet ?? [];
    const bySku = sheet.length > 0 && sheet.every((row) => row.sku);
    const named = new Set(sheet.map((row) => row.sku));
    const knownOf = (rows) =>
      rows
        .filter((row) => row.samePart && !(sheet.length && (!bySku || named.has(row.sku))))
        .map((row) => row.sku);
    const photosNow = () => wanted.map((p) => opened.get(p.id)).filter(Boolean);
    const writeJob = (extra) =>
      fs.writeFileSync(
        path.join(dir, 'job.json'),
        JSON.stringify(
          {
            folderName: job.folderName,
            notes: job.notes,
            sheet: job.sheet ?? [],
            photos: photosNow(),
            ...extra,
          },
          null,
          1,
        ),
      );

    // 2. Do they already have a listing for this part? A sticker without a code
    // is worth a look of its own only when we have an item with this number;
    // otherwise the part is new and is described below in one go.
    let found = await ask(false);
    const series = photoSeries(job.photos.map((p) => p.filename));
    const unread = wanted.some((p) => !seen.labelled.includes(p.id));
    if (skus.length < series && found.numberListed && unread) {
      await open(wanted);
      writeJob({});
      const read = await runClaude(dir, 'labels.md', LABELS, 'Read');
      skus = [...new Set([...skus, ...read.stickers.map((s) => s.sku)])];
      partNumbers = [
        ...new Set([...partNumbers, ...read.stickers.map((s) => s.partNumber).filter(Boolean)]),
      ];
      Object.assign(seen, { skus, partNumbers, labelled: wanted.map((p) => p.id) });
      saveSeen(job.id, seen);
      found = await ask(false);
    }
    const known = knownOf(found.existing);
    const complete = skus.length >= series || !unread || found.numberListed;
    let items;
    if (skus.length && complete && known.length === new Set(skus).size) {
      items = known.map((sku) =>
        knownItem(sku, partNumbers[0] ?? null, known.length === 1 ? allIds : []),
      );
    } else {
      // 3. New: gather what others sell under this number and describe it.
      await open(wanted);
      const photos = photosNow();
      const { market, siblings, vehicles } = await ask(true);
      const stickers = skus.map((sku) => ({
        sku,
        alreadyListed: known.includes(sku) || (bySku && !named.has(sku)),
      }));
      writeJob({ stickers, vehicles, market, siblings });
      // Vehicles settled by eBay's list: nothing is left to look up on the web.
      const tools = vehicles.length ? 'Read' : 'Read,WebSearch';
      const answer = await runClaude(dir, 'enrich.md', ENRICH, tools);
      items = tidyItems(answer, { photos, market, skus });
      // Photos beyond the ones looked at still belong to a single item.
      if (items.length === 1) {
        const extra = allIds.filter((id) => !photos.some((p) => p.id === id));
        items[0].photoIds.push(...extra);
      }
      items = addMissing(items, skus, known, job.partNumber);
      const read = items.map((item) => item.sku).filter(Boolean);
      Object.assign(seen, {
        skus: [...new Set([...skus, ...read])],
        labelled: wanted.map((p) => p.id),
      });
    }
    saveSeen(job.id, seen);
    const { outcomes } = await api(`jobs/${job.id}/result`, {
      claimToken: job.claimToken,
      // The server takes 60 photos an item and lists the first 24.
      items: items.map((item) => ({ ...item, photoIds: item.photoIds.slice(0, 60) })),
    });
    for (const o of outcomes) {
      log(`${job.folderName}: ${o.sku ?? 'no SKU'} ${o.outcome} ${o.reasons.join('; ')}`);
    }
  } finally {
    if (!config.keepWork) fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** One folder from start to end; a failed one goes back to the server's queue. */
async function handle(job) {
  try {
    await processFolder(job);
  } catch (err) {
    log(`${job.folderName}: ${err.message}`);
    if (err instanceof StopRun) problem ??= err.message;
    // 409: new photos arrived meanwhile; the folder is queued again.
    if (err.status === 409) return;
    await api(`jobs/${job.id}/fail`, {
      claimToken: job.claimToken,
      error: err.message.slice(0, 1000),
      release: err instanceof StopRun,
    }).catch((e) => log(`${job.folderName}: ${e.message}`));
  }
}

// ─── Stickers of folders on hold ─────────────────────────────────

const STICKERS_AGAIN_MS = 2 * 60_000;
let askStickersAt = 0;

/** The next folder whose stickers nobody read; asks again now and then only. */
async function nextStickerFolder() {
  if (Date.now() < askStickersAt) return null;
  const { folders } = await api('stickers/claim', { limit: 1 }).catch((err) => {
    // A server from before this step existed: folders go on as usual.
    if (err.status === 404) return { folders: [] };
    throw err;
  });
  if (!folders.length) askStickersAt = Date.now() + STICKERS_AGAIN_MS;
  return folders[0] ?? null;
}

/**
 * Only the SKUs, for the pipeline sheet: no listing is made and eBay is not
 * asked. Claude looks at photos whose codes name fewer items than they show.
 */
async function readStickers(folder) {
  const dir = path.join(DATA, 'work', `stickers-${folder.id}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    // Shared with processFolder, which then need not read these photos again.
    const seen = readSeen(folder.jobId);
    const wanted = folder.photos.slice(0, config.maxPhotos);
    const { opened, open } = photoOpener(folder.folderName, wanted, dir, seen);
    await open(wanted);
    const photos = wanted.map((p) => opened.get(p.id)).filter(Boolean);
    let skus = skusFromCodes(photos);
    const scanned = skus.length;
    // Batch by batch: shown all at once, Claude stops at an older unit's sticker.
    for (const batch of photoBatches(wanted)) {
      const shown = batch.map((p) => opened.get(p.id)).filter(Boolean);
      const items = photoSeries(batch.map((p) => p.filename));
      if (!shown.length || skusFromCodes(shown).length >= items) continue;
      fs.writeFileSync(
        path.join(dir, 'job.json'),
        JSON.stringify({ folderName: folder.folderName, items, photos: shown }, null, 1),
      );
      const read = await runClaude(dir, 'labels.md', LABELS, 'Read');
      skus = [...new Set([...skus, ...read.stickers.map((s) => cleanSku(s.sku)).filter(Boolean)])];
      seen.labelled = [...new Set([...seen.labelled, ...shown.map((p) => p.id)])];
    }
    seen.skus = [...new Set([...seen.skus, ...skus])];
    saveSeen(folder.jobId, seen);
    await api(`stickers/${folder.id}/result`, { photoIds: photos.map((p) => p.id), skus });
    log(`${folder.folderName}: stickers ${skus.join(', ') || 'not found'} (${scanned} scanned)`);
  } catch (err) {
    // The server hands it out again in half an hour, three times at most.
    log(`${folder.folderName}: stickers: ${err.message}`);
    if (err instanceof StopRun) {
      problem ??= err.message;
      await api(`stickers/${folder.id}/release`, {}).catch((e) => log(e.message));
    }
  } finally {
    if (!config.keepWork) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ─── Listings without vehicles ───────────────────────────────────

const VEHICLES_AGAIN_MS = 2 * 60_000;
let vehicleTasks = [];
let askVehiclesAt = 0;

/** The next listing to find vehicles for; asks the server now and then only. */
async function nextVehicleTask() {
  if (!vehicleTasks.length && Date.now() >= askVehiclesAt) {
    askVehiclesAt = Date.now() + VEHICLES_AGAIN_MS;
    const { tasks, settled, more } = await api('vehicles/claim', {
      limit: config.parallel,
    }).catch((err) => {
      // A server from before this step existed: folders go on as usual.
      if (err.status === 404) return { tasks: [], settled: 0, more: false };
      throw err;
    });
    if (settled) log(`${settled} listings got vehicles from eBay's vehicle list`);
    vehicleTasks.push(...tasks);
    if (more) askVehiclesAt = 0;
    // The vehicle list settled this batch alone: straight on to the next one.
    if (more && !vehicleTasks.length) return nextVehicleTask();
  }
  return vehicleTasks.shift();
}

async function findVehicles({ id, ...task }) {
  const dir = path.join(DATA, 'work', `vehicles-${id}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(task, null, 1));
    const answer = await runClaude(dir, 'vehicles.md', VEHICLES, 'Read,WebSearch');
    const { vehicles, listings } = await api(`vehicles/${id}/result`, tidyVehicles(answer, task.models));
    const found = vehicles.map((v) => `${v.model} ${v.yearFrom}-${v.yearTo}`).join(', ');
    log(`${task.partNumber}: vehicles ${found || 'not found'}${listings > 1 ? ` (${listings} listings)` : ''}`);
  } catch (err) {
    // The server hands it out once more later.
    log(`${task.partNumber}: vehicles: ${err.message}`);
    if (err instanceof StopRun) problem ??= err.message;
  } finally {
    if (!config.keepWork) fs.rmSync(dir, { recursive: true, force: true });
  }
}

const heartbeat = () =>
  api('heartbeat', { host: os.hostname(), problem, aiCallsToday: aiState().calls });

async function main() {
  fs.mkdirSync(DATA, { recursive: true });
  if (!takeLock()) return;
  problem = stillSignedOut() ? SIGNED_OUT : stillPaused();
  const end = Date.now() + config.runMinutes * 60_000;
  let busy = 0;
  let folders = 0;
  let stickers = 0;
  // Each slot takes the next folder as soon as its last one is done, so a slow
  // folder holds nobody up.
  const slot = async (index) => {
    // One after the other: free memory shows only what already started.
    await pause(index * 3000);
    while (!problem && Date.now() < end) {
      if (busy && os.freemem() < config.minFreeMemory * 1024 * 1024) {
        await pause(5000);
        continue;
      }
      busy++;
      try {
        // First, because people wait for the sheet and it takes seconds.
        const folder = await nextStickerFolder();
        if (folder) {
          stickers++;
          await readStickers(folder);
          continue;
        }
        const task = await nextVehicleTask();
        if (task) {
          await findVehicles(task);
          continue;
        }
        const { jobs } = await api('claim', { limit: 1 });
        if (!jobs.length) return;
        folders++;
        await handle(jobs[0]);
      } finally {
        busy--;
      }
    }
  };
  const beat = setInterval(() => heartbeat().catch(() => {}), 5 * 60_000);
  try {
    const slots = await Promise.allSettled(
      Array.from({ length: config.parallel }, (_, index) => slot(index)),
    );
    const failed = slots.find((s) => s.status === 'rejected');
    if (failed) throw failed.reason;
    await heartbeat();
  } catch (err) {
    log(`Run stopped: ${err.message}`);
    process.exitCode = 1;
  } finally {
    clearInterval(beat);
    if (folders || stickers) {
      const percent = (window) => `${Math.round(window.used * 100)}%`;
      const plan = lastUse
        ? `, Claude plan: 5 hours ${percent(lastUse.fiveHour)}, week ${percent(lastUse.week)}`
        : '';
      log(`Run done: ${folders} folders, stickers of ${stickers}, ${aiState().calls} Claude runs today${plan}${problem ? `; ${problem}` : ''}`);
    }
    fs.rmSync(LOCK, { force: true });
  }
}

await main();
