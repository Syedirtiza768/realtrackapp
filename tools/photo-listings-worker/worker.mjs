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
  knownItem,
  numbersFromCodes,
  photoSeries,
  readClaudeOutput,
  skusFromCodes,
  tidyItems,
} from './lib.mjs';
import { readPhoto } from './photos.mjs';
import { ENRICH, LABELS } from './schemas.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.PHOTO_LISTINGS_HOME ?? path.join(HERE, 'data');
const config = {
  model: 'claude-haiku-5-5',
  effort: 'medium',
  /** Runs of Claude a day; the rest waits until tomorrow. */
  aiCallsPerDay: 300,
  runMinutes: 25,
  parallel: 2,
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
      await new Promise((resolve) => setTimeout(resolve, 15_000));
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
  try {
    const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    if (state.day === today) return state;
  } catch {
    // First run.
  }
  return { day: today, calls: 0 };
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
    '--output-format', 'json',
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

async function processFolder(job) {
  const dir = path.join(DATA, 'work', job.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    // What an earlier look at this folder read, so photos that were added later
    // do not make us read the others again.
    const seen = readSeen(job.id);
    const wanted = job.photos.slice(0, config.maxPhotos);
    const opened = new Map();
    const open = async (list) => {
      for (const photo of list) {
        if (opened.has(photo.id)) continue;
        try {
          const read = await readPhoto(config.server, photo, wanted.indexOf(photo), dir);
          opened.set(photo.id, read);
          seen.codes[photo.id] = read.codes;
        } catch (err) {
          log(`${job.folderName}: ${err.message}`);
        }
      }
      // The sticker may be on a missing one: better try again than guess.
      const missing = list.filter((p) => !opened.has(p.id)).length;
      if (!list.length || missing > (list.length - missing) / 3) {
        throw new Error(`${missing} photos could not be opened`);
      }
    };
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
    const knownOf = (rows) => rows.filter((row) => row.samePart).map((row) => row.sku);
    const photosNow = () => wanted.map((p) => opened.get(p.id)).filter(Boolean);
    const writeJob = (extra) =>
      fs.writeFileSync(
        path.join(dir, 'job.json'),
        JSON.stringify(
          { folderName: job.folderName, notes: job.notes, photos: photosNow(), ...extra },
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
      const stickers = skus.map((sku) => ({ sku, alreadyListed: known.includes(sku) }));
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
      items,
    });
    for (const o of outcomes) {
      log(`${job.folderName}: ${o.sku ?? 'no SKU'} ${o.outcome} ${o.reasons.join('; ')}`);
    }
  } finally {
    if (!config.keepWork) fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(DATA, { recursive: true });
  if (!takeLock()) return;
  let problem = stillSignedOut() ? SIGNED_OUT : null;
  try {
    const end = Date.now() + config.runMinutes * 60_000;
    while (!problem && Date.now() < end) {
      const { jobs } = await api('claim', { limit: config.parallel });
      if (!jobs.length) break;
      await Promise.all(
        jobs.map(async (job) => {
          try {
            await processFolder(job);
          } catch (err) {
            log(`${job.folderName}: ${err.message}`);
            if (err instanceof StopRun) problem = err.message;
            // 409: new photos arrived meanwhile; the folder is queued again.
            if (err.status === 409) return;
            await api(`jobs/${job.id}/fail`, {
              claimToken: job.claimToken,
              error: err.message.slice(0, 1000),
              release: err instanceof StopRun,
            }).catch((e) => log(`${job.folderName}: ${e.message}`));
          }
        }),
      );
    }
    await api('heartbeat', { host: os.hostname(), problem, aiCallsToday: aiState().calls });
  } catch (err) {
    log(`Run stopped: ${err.message}`);
    process.exitCode = 1;
  } finally {
    fs.rmSync(LOCK, { force: true });
  }
}

await main();
