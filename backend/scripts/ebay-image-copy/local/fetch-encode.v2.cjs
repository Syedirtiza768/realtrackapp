'use strict';
/**
 * Local fetch and encode for the eBay listing photo copy (v2).
 *
 * Same contract as fetch-encode.cjs, with the 2026-12-21 review findings fixed. Reads one
 * URL per line from --input, fetches each eBay-hosted image, and writes the same five WebP
 * files the server job writes (see copy-ebay-images.cjs) under --out/catalog-images/ebay-copy/.
 * It also maintains --out/manifest.tsv with one row per URL. Nothing is uploaded and no
 * database is touched: the server job reads the folder with --ingest.
 *
 * Resume rules:
 *   - A URL is settled when its row is done (all five files present, non-empty and the size
 *     recorded in the row) or terminal (gone, too_large, decode_failed, out_of_scope).
 *   - Rows with status failed, and done rows whose files are missing or the wrong size, are
 *     fetched again. A URL stopped before its result is known writes no row.
 *
 * Durability:
 *   - Each WebP is written to a temp name, fsynced, then renamed into place. A row is written
 *     only after all five files are in place.
 *   - The manifest is held in memory and rewritten atomically (temp name, fsync, rename)
 *     every 100 new rows, on every heartbeat and at exit. It never holds a partial line.
 *   - Startup repairs the manifest: a partial last line, invalid rows, duplicate digests,
 *     failed rows and done rows without matching files are dropped (the old file is kept as
 *     manifest.tsv.bak-<time> when anything was dropped), and WebP files that no kept done row
 *     names are removed.
 *
 * Process behaviour:
 *   - SIGINT, SIGTERM and SIGHUP stop new work, let in-flight URLs finish for up to 60 s,
 *     write the manifest, log an exit event and exit 130. A second signal exits at once.
 *   - uncaughtException and unhandledRejection log a fatal event and exit 2.
 *   - A heartbeat event is written every 30 s (processed, of, perSec, counts, rssMB, free space).
 *     Every 30 s the same tick checks the parent process (--parent-pid, default the process's
 *     parent): when it is gone the run drains and exits 130. It also checks for the stop file
 *     out/encoder.stop, which the driver creates when driver.stop is present; the run drains the
 *     same way. Free space below 2 GB on the out drive drains the run and exits 8 (low-disk).
 *   - out/encoder.lock.d is an atomic mkdir lock. It stops a second encoder using the same out
 *     folder. A stale lock is removed only when its recorded pid and token are unchanged since
 *     they were read. An empty or incomplete record (a crash between the two writes) is stale only
 *     after the lock folder is 60 s old (R3-A). (The old encoder used a file named encoder.lock; that
 *     name is not reused.)
 *
 * Exit codes: 0 finished, 130 stopped (signal, stop file or parent gone), 2 uncaught error,
 * unreadable input or unreadable manifest, 3 fatal disk error, 4 another encoder holds
 * encoder.lock.d, 5 more than half of the URLs failed, 7 stopped because of a network outage
 * (--net-breaker consecutive network errors), 8 stopped because free space fell below 2 GB,
 * 9 stopped because a block was suspected (a storm of 401, 403, 407 or 451 responses, or HTML
 * bodies on 200; see the block rules below), 10 stopped because the run-wide pause budget
 * (PAUSE_BUDGET_MS of throttle and breaker pauses) was used up.
 * The finished event carries "stopped": true for any stop, so callers can check it.
 *
 * Status mapping (HTTP and body outcomes; the server accepts done, gone, too_large,
 * decode_failed, out_of_scope as terminal, and failed is the only retryable status):
 *   - 404, 410: gone.
 *   - 400, 401, 451, 403 without Retry-After, and any other 4xx except 408, 425, 429 and the
 *     throttled 403: gone. A retry of the same request will not succeed, and gone is the nearest
 *     accepted terminal status (the server has no "refused" status).
 *   - 429, 503 and 403 with Retry-After: throttled. They pause the run and do not use up attempts;
 *     after THROTTLE_BUDGET responses the URL is failed (retryable).
 *   - 408, 425, 5xx, network errors, timeouts and stalls: failed after FETCH_ATTEMPTS (retryable).
 *   - A 200 whose body is empty: failed (retryable; a truncated or empty CDN answer is transient).
 *   - A 200 whose body is not an image: decode_failed (the bytes can never become WebP).
 *   - A line that is not a URL, or a host outside the eBay image hosts: out_of_scope.
 *   - A transform that does not finish within --transform-timeout-ms: failed (retryable). It is a
 *     resource limit, not a property of the image.
 *   - A transform that ends the whole process (a native crash) is counted through the inflight
 *     markers (out/inflight). The third crash on the same URL records decode_failed.
 *
 * Block rules (storm breaker, fix round 4, review F2). Block-class outcomes are 401, 403 without
 * Retry-After, 407, 451 and an HTML or other non-image body on 200. 404 and 410 are normal and are
 * not counted. The window is the last BLOCK_WINDOW final outcomes:
 *   - at BLOCK_SUSPECT block-class outcomes in the window, block-class rows are written as failed
 *     (retryable, "suspected block"), so the chunk cannot ship clean while a storm lasts;
 *   - at BLOCK_TRIP block-class outcomes, the run stops (exit 9), and block-class URLs get no row, so
 *     they are fetched again on the next run.
 * Per-status counts (http) and the block window are on each heartbeat and on the finished event.
 *
 * Transforms run in worker threads (same transform() code). A transform that does not finish
 * within --transform-timeout-ms (default 60000) is abandoned: its worker is terminated and the
 * URL gets a failed row (retryable) with the error "transform did not finish ...".
 *
 * Source bodies are held in memory until transformed. Fetch concurrency is capped so that the
 * bodies in flight stay under BODY_MEMORY_BUDGET (1 GB, 40 bodies of MAX_SOURCE_BYTES at most).
 *
 * Usage:
 *   node fetch-encode.v2.cjs --input urls.txt --out C:/copy-work/out/c0000 [--max-rps 10]
 *     [--fetch-concurrency 16] [--threads 2] [--limit n] [--request-timeout-s 30] [--stall-timeout-s 15]
 *     [--transform-timeout-ms 60000] [--net-breaker 60] [--parent-pid n]
 *   Needs NODE_PATH pointing at a node_modules folder that has sharp 0.34.x.
 *
 * Keep transform() and the variant spec in step with copy-ebay-images.cjs and
 * backend/src/storage/image-processor.service.ts.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const sharp = require('sharp');

// A worker thread only runs transform(); it never reads arguments or touches the out folder.
const IS_TRANSFORM_WORKER = !isMainThread && Boolean(workerData) && workerData.role === 'transform';

// Must match VARIANTS / CANONICAL in backend/src/storage/image-processor.service.ts.
const VARIANTS = [
  { suffix: '_thumb', width: 200, height: 200, fit: 'cover', quality: 75 },
  { suffix: '_sm', width: 320, height: 320, fit: 'inside', quality: 78 },
  { suffix: '_medium', width: 800, height: 800, fit: 'inside', quality: 80 },
  { suffix: '_lg', width: 1200, height: 1200, fit: 'inside', quality: 82 },
];
const CANONICAL_MAX = 2048;
const CANONICAL_QUALITY = 85;
const MAX_PIXEL_COUNT = 4096 * 4096;
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const FETCH_ATTEMPTS = 3; // transient failures per URL: network, timeout, stall, 5xx, 408, 425
const THROTTLE_BUDGET = 20; // throttled responses per URL; these do not use up FETCH_ATTEMPTS
const MAX_REDIRECTS = 5;
const MAX_PAUSE_MS = 3_600_000;
const USER_AGENT = 'image-fetch/1.0';
const ALLOWED_DOMAINS = ['ebayimg.com', 'ebaystatic.com'];
// Same as copy-ebay-images.cjs OWN_HOSTS for the production bucket and app host.
const OWN_HOSTS = new Set([
  'solarrisebackupbucket.s3.amazonaws.com',
  'solarrisebackupbucket.s3.us-east-1.amazonaws.com',
  'app.omnicoreholding.com',
]);
const MANIFEST_HEADER = [
  'digest', 'status', 'url', 'host', 'width', 'height',
  'canonical_bytes', 'thumb_bytes', 'sm_bytes', 'medium_bytes', 'lg_bytes',
  'dominant_color', 'http_status', 'error',
];
const MANIFEST_COLS = MANIFEST_HEADER.length;
const COL = Object.fromEntries(MANIFEST_HEADER.map((k, i) => [k, i]));
const TERMINAL_STATUSES = new Set(['gone', 'too_large', 'decode_failed', 'out_of_scope']);
const KNOWN_STATUSES = new Set(['done', 'failed', ...TERMINAL_STATUSES]);
const FLUSH_EVERY_ROWS = 100;
const HEARTBEAT_MS = 30_000;
const DRAIN_MS = 60_000;
const MIN_FREE_BYTES = 2 * 1024 ** 3;
const DISK_CHECK_EVERY = 500;
const FATAL_FS_CODES = new Set(['ENOSPC', 'EMFILE', 'ENFILE', 'EROFS', 'EIO', 'LOWDISK']);
// Locks from antivirus or the indexer are retried; if they still fail they are fatal.
const RETRY_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const EXIT = {
  finished: 0, stopped: 130, uncaught: 2, fatal: 3, locked: 4, mostlyFailed: 5, network: 7, lowDisk: 8,
  blockSuspected: 9, pauseBudget: 10,
};
// Run-wide pause budget: throttle and network-breaker pauses add up; past this the run stops (exit 10).
const PAUSE_BUDGET_MS = 2 * 60 * 60 * 1000;
// Block-storm breaker (see the header). Statuses that count as block-class when final.
const BLOCK_WINDOW = 100;
const BLOCK_SUSPECT = 10;
const BLOCK_TRIP = 40;
const BLOCK_HTTP = new Set([401, 403, 407, 451]);
// A transform that ends the process leaves its inflight marker behind; this many crashes on one URL
// record decode_failed (the URL is then treated as a poison pill, not retried forever).
const CRASH_LIMIT = 3;
const INFLIGHT_DIR_NAME = 'inflight';
const FILE_NAME_RE = /^([0-9a-f]{20})(?:_(?:thumb|sm|medium|lg))?\.webp(\.tmp-.*)?$/;
// Source bodies held in memory at once (fetch workers hold a body until its transform ends).
const BODY_MEMORY_BUDGET = 1024 * 1024 * 1024;
const LOCK_DIR_NAME = 'encoder.lock.d';   // atomic mkdir lock; not the old file named encoder.lock
const STOP_FILE_NAME = 'encoder.stop';    // created by the driver when driver.stop is present

const args = IS_TRANSFORM_WORKER ? {} : parseArgs(process.argv.slice(2));
const INPUT = IS_TRANSFORM_WORKER ? '' : required('input');
const OUT = IS_TRANSFORM_WORKER ? '' : path.resolve(required('out'));
const MAX_RPS = intArg('max-rps', 10, 1, 50);
const REQUESTED_FETCH_CONCURRENCY = intArg('fetch-concurrency', 16, 1, 64);
const FETCH_CONCURRENCY = Math.min(REQUESTED_FETCH_CONCURRENCY, Math.floor(BODY_MEMORY_BUDGET / MAX_SOURCE_BYTES));
const PARENT_PID = intArg('parent-pid', process.ppid, 1, 2147483647);
const THREADS = intArg('threads', 2, 1, 16);
const LIMIT = args.limit !== undefined ? intArg('limit', 0, 1, 1e9) : Infinity;
const REQUEST_TIMEOUT_MS = intArg('request-timeout-s', 30, 5, 600) * 1000;
const STALL_TIMEOUT_MS = intArg('stall-timeout-s', 15, 3, 300) * 1000;
const TRANSFORM_TIMEOUT_MS = intArg('transform-timeout-ms', 60_000, 1, 600_000);
const NET_BREAKER = intArg('net-breaker', 60, 2, 100_000);

sharp.concurrency(THREADS);
sharp.cache({ memory: 256, files: 0, items: 50 });

const MANIFEST = path.join(OUT, 'manifest.tsv');
const FILES_DIR = path.join(OUT, 'catalog-images', 'ebay-copy');
const LOCK = path.join(OUT, LOCK_DIR_NAME);
const STOP_FILE = path.join(OUT, STOP_FILE_NAME);
const INFLIGHT_DIR = path.join(OUT, INFLIGHT_DIR_NAME);
// Unique per encoder run. A stale lock is removed only while its record still holds this token.
const LOCK_TOKEN = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

// ---- run state -------------------------------------------------------------

let stopping = false;
let stopReason = null;
let stopAt = 0;
let fatalError = null;
let lowDiskMB = null;
let lockHeld = false;
let finalized = false;
let manifestReady = false;
let dirtyRows = 0;
let todoCount = 0;
let processed = 0;
let inFlight = 0;
let lastProgressAt = Date.now();
let diskUnavailableLogged = false;
let heartbeatTimer = null;
let netErrStreak = 0; // consecutive network errors across all workers (see noteNetError)
const t0 = Date.now();
const counts = {
  done: 0, failed: 0, gone: 0, too_large: 0, decode_failed: 0, out_of_scope: 0,
  skipped_own: 0, resumed: 0, interrupted: 0, throttled: 0, retried: 0, worker_error: 0,
};
// digest -> { status, line }. The manifest on disk is always a rewrite of this map.
const rows = new Map();

// Block-storm window: one entry (1 = block-class) per final outcome, the last BLOCK_WINDOW kept.
const blockWindow = [];
let blockInWindow = 0;
let blockSuspect = false;
let blockTripped = false;
// HTTP statuses seen on final responses, for the heartbeat and the finished event.
const httpSeen = new Map();
// digest -> crashes counted from leftover inflight markers (only URLs with fewer than CRASH_LIMIT).
const crashCounts = new Map();

const pauseGate = {
  until: 0,
  spentMs: 0, // total pause time granted this run (summed, overlaps counted once)
  pause(ms) {
    const safe = Number.isFinite(ms) ? Math.max(ms, 0) : 30_000;
    const now = Date.now();
    const next = Math.max(this.until, now + safe);
    this.spentMs += Math.max(0, next - Math.max(this.until, now));
    this.until = next;
    if (this.spentMs > PAUSE_BUDGET_MS) requestStop('pause-budget');
  },
  async wait() {
    while (!stopping && Date.now() < this.until) {
      await sleep(Math.min(1000, this.until - Date.now()));
    }
  },
};
const pace = {
  next: 0,
  gapMs: Math.ceil(1000 / MAX_RPS), // ceil, so the rate never exceeds --max-rps
  async take() {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gapMs;
    if (at > now) await sleep(at - now);
  },
};

/** Limits how many transforms run at once (decode and encode hold memory). */
function makeGate(slots) {
  let active = 0;
  const waiting = [];
  return {
    async run(fn) {
      if (active < slots) active += 1;
      else await new Promise((resolve) => waiting.push(resolve));
      try {
        return await fn();
      } finally {
        const nextUp = waiting.shift();
        if (nextUp) nextUp(); // hand the slot straight to the next caller
        else active -= 1;
      }
    },
  };
}
const transformGate = makeGate(THREADS * 2);

// ---- transform worker pool -------------------------------------------------
// Each transform runs in a worker thread, so a native call that never returns can be abandoned
// after TRANSFORM_TIMEOUT_MS. Workers are reused; an abandoned worker is terminated.

class TransformTimeout extends Error {}
const transformPool = [];

function spawnTransformWorker() {
  // alive is cleared when the worker errors or exits, so an idle dead worker is never reused (F16).
  const rec = { worker: null, pending: null, alive: true };
  rec.worker = new Worker(__filename, { workerData: { role: 'transform' } });
  const settle = (fn) => {
    const p = rec.pending;
    rec.pending = null;
    if (p) fn(p);
  };
  rec.worker.on('message', (reply) => settle((p) => p.resolve(reply)));
  rec.worker.on('error', (e) => {
    rec.alive = false;
    settle((p) => p.reject(e));
  });
  rec.worker.on('exit', () => {
    rec.alive = false;
    settle((p) => p.reject(new Error('transform worker exited')));
  });
  return rec;
}

/** Runs transform(buf) in a pooled worker. Rejects with TransformTimeout past the deadline. */
async function transformInWorker(buf) {
  return transformGate.run(async () => {
    let rec = null;
    while (transformPool.length > 0 && !rec) {
      const candidate = transformPool.pop();
      if (candidate.alive) rec = candidate;
    }
    if (!rec) rec = spawnTransformWorker();
    let timer = null;
    let reply;
    try {
      reply = await new Promise((resolve, reject) => {
        timer = setTimeout(
          () => reject(new TransformTimeout(`transform did not finish in ${TRANSFORM_TIMEOUT_MS} ms`)),
          TRANSFORM_TIMEOUT_MS,
        );
        rec.pending = { resolve, reject };
        rec.worker.postMessage(buf);
      });
    } catch (e) {
      clearTimeout(timer);
      rec.pending = null;
      rec.worker.terminate().catch(() => {}); // a stuck native call cannot be cancelled; drop the worker
      throw e;
    }
    clearTimeout(timer);
    if (rec.alive) transformPool.push(rec);
    if (!reply.ok) throw new Error(reply.error);
    return reply.result;
  });
}

/** Worker side: answers transform requests until the process exits. */
function startTransformWorker() {
  parentPort.on('message', async (buf) => {
    let reply;
    try {
      const result = await transform(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength));
      reply = { ok: true, result };
    } catch (e) {
      reply = { ok: false, error: short(e) };
    }
    parentPort.postMessage(reply);
  });
}

// ---- network breaker -------------------------------------------------------

/** Every 10 consecutive network errors pause all workers; NET_BREAKER in a row stops the run. */
function noteNetError() {
  netErrStreak += 1;
  if (netErrStreak % 10 === 0) {
    const ms = Math.min(600_000, 60_000 * (netErrStreak / 10));
    pauseGate.pause(ms);
    log('network-pause', { streak: netErrStreak, pauseMs: ms });
  }
  if (netErrStreak >= NET_BREAKER) requestStop('network-outage');
}

function noteNetOk() {
  netErrStreak = 0;
}

// ---- helpers ---------------------------------------------------------------

function required(name) {
  const v = args[name];
  if (!v || v === 'true') throw new Error(`--${name} is required`);
  return v;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument ${a}`);
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = 'true';
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function intArg(name, def, lo, hi) {
  if (args[name] === undefined) return def;
  const n = Number(args[name]);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`--${name} must be a whole number from ${lo} to ${hi}`);
  return n;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function short(e) {
  return String((e && (e.message || e)) || 'unknown error').replace(/\s+/g, ' ').slice(0, 300);
}

/** Synchronous stdout write, so the last events survive process.exit. */
function writeLine(line) {
  try {
    fs.writeSync(1, `${line}\n`);
  } catch {
    // stdout is gone; there is nowhere else to report this
  }
}

function log(event, data = {}) {
  writeLine(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

/**
 * First line of a lock record file. Null while the file does not exist yet, or while it is empty (the holder
 * has created it but not written it: an incomplete record, R3-A). Other read errors throw.
 */
function readLockField(name, dir = LOCK) {
  try {
    const v = fs.readFileSync(path.join(dir, name), 'utf8').split('\n')[0].replace(/\r/g, '').trim();
    return v === '' ? null : v;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
}

function rssMB() {
  return Math.round(process.memoryUsage().rss / 1048576);
}

function perSec() {
  return +(processed / Math.max((Date.now() - t0) / 1000, 1)).toFixed(2);
}

function isFatalFs(e) {
  return Boolean(e && (FATAL_FS_CODES.has(e.code) || RETRY_FS_CODES.has(e.code)));
}

function digestOf(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 20);
}

function hostOf(url) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

function isAllowedHostname(hostname) {
  const h = hostname.toLowerCase();
  return ALLOWED_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Same signature check as ImageProcessorService.validateMagicBytes. */
function looksLikeImage(b) {
  if (b.length < 12) return false;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // JPEG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // PNG
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return true;
  if (b.toString('ascii', 4, 8) === 'ftyp') return true; // HEIC / AVIF
  if (b.toString('ascii', 0, 4) === 'GIF8') return true;
  if (b[0] === 0x42 && b[1] === 0x4d) return true; // BMP
  return false;
}

/** Resolves when the promise settles or after 5 s, so a cancel that never returns cannot stall a worker. */
function boundedCancel(p) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, 5_000);
    t.unref();
    Promise.resolve(p).then(
      () => {
        clearTimeout(t);
        resolve();
      },
      () => {
        clearTimeout(t);
        resolve();
      },
    );
  });
}

async function cancelBody(res) {
  if (res.body) await boundedCancel(res.body.cancel());
}

/** Reads the body, aborting when no bytes arrive for STALL_TIMEOUT_MS or when it passes the byte cap. */
async function readCapped(res, ac, ctl) {
  if (!res.body) return { buf: Buffer.alloc(0) };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await readWithStallGuard(reader, ac, ctl);
    if (done) break;
    total += value.length;
    if (total > MAX_SOURCE_BYTES) {
      await boundedCancel(reader.cancel());
      return { tooLarge: true };
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return { buf: Buffer.concat(chunks, total) };
}

function readWithStallGuard(reader, ac, ctl) {
  return new Promise((resolve, reject) => {
    const stall = setTimeout(() => {
      ctl.stalled = true;
      ac.abort();
      boundedCancel(reader.cancel());
      reject(new Error(`no bytes for ${STALL_TIMEOUT_MS / 1000} s`));
    }, STALL_TIMEOUT_MS);
    reader.read().then(
      (v) => {
        clearTimeout(stall);
        resolve(v);
      },
      (e) => {
        clearTimeout(stall);
        reject(e);
      },
    );
  });
}

/** Pause for a throttled response: Retry-After as seconds or HTTP date, 5 s to 1 h. */
function throttlePauseMs(res, multiplier) {
  const header = (res.headers.get('retry-after') || '').trim();
  let ms = NaN;
  if (/^\d+$/.test(header)) {
    ms = Number(header) * 1000;
  } else if (header) {
    const t = Date.parse(header);
    if (Number.isFinite(t)) ms = t - Date.now();
  }
  const fallback = 30_000 * multiplier;
  const wanted = Number.isFinite(ms) ? ms : fallback;
  return Math.min(Math.max(wanted, 5_000), MAX_PAUSE_MS);
}

/**
 * Follows redirects by hand, so every hop is checked against the allowlist and paced before
 * it is requested. Returns { res, ac, ctl, timer } for a final response; the caller clears timer.
 * Returns { terminal, error } for an out-of-scope hop, { interrupted } on stop, or { error }.
 */
async function requestWithRedirects(startUrl) {
  let current = startUrl;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const host = hostOf(current);
      const hostname = host ? host.split(':')[0] : '';
      if (!host || !isAllowedHostname(hostname)) {
        return { terminal: 'out_of_scope', error: `redirected to ${hostname || 'an invalid URL'}` };
      }
      await pauseGate.wait();
      if (stopping) return { interrupted: true };
      await pace.take();
      const ac = new AbortController();
      const ctl = { timedOut: false, stalled: false };
      const timer = setTimeout(() => {
        ctl.timedOut = true;
        ac.abort();
      }, REQUEST_TIMEOUT_MS);
      let res;
      try {
        res = await fetch(current, {
          redirect: 'manual',
          signal: ac.signal,
          headers: { 'User-Agent': USER_AGENT, Accept: 'image/*' },
        });
      } catch (e) {
        clearTimeout(timer);
        return { error: ctl.timedOut ? 'timeout' : short(e), network: true };
      }
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        clearTimeout(timer);
        await cancelBody(res);
        current = new URL(location, current).href;
        continue;
      }
      return { res, ac, ctl, timer };
    }
    return { error: 'too many redirects' };
  } catch (e) {
    return { error: `bad redirect: ${short(e)}` };
  }
}

/**
 * Downloads one source image. Returns { buf, httpStatus, contentType } on success,
 * { terminal, httpStatus, error } for permanent outcomes, { error, httpStatus } when the
 * attempts are used up (the row is failed and the URL is fetched again on the next run),
 * or { interrupted: true } when a stop arrived before the result was known.
 */
async function fetchSource(url) {
  let lastError = 'unknown';
  let lastStatus = null;
  let attempts = 0;
  let throttles = 0;
  while (attempts < FETCH_ATTEMPTS) {
    if (stopping) return { interrupted: true };
    await pauseGate.wait();
    if (stopping) return { interrupted: true };
    const hop = await requestWithRedirects(url);
    if (hop.interrupted || hop.terminal) return hop;
    if (hop.error) {
      if (hop.network) noteNetError();
      attempts += 1;
      counts.retried += 1;
      lastError = hop.error;
      await sleep(2_000 * attempts);
      continue;
    }
    const { res, ac, ctl, timer } = hop;
    noteNetOk();
    lastStatus = res.status;
    httpSeen.set(res.status, (httpSeen.get(res.status) || 0) + 1);
    try {
      if (res.status === 404 || res.status === 410) {
        await cancelBody(res);
        return { terminal: 'gone', httpStatus: res.status, error: `HTTP ${res.status}` };
      }
      if (res.status === 429 || res.status === 503 || (res.status === 403 && res.headers.get('retry-after'))) {
        const ms = throttlePauseMs(res, throttles + 1);
        await cancelBody(res);
        throttles += 1;
        counts.throttled += 1;
        lastError = `HTTP ${res.status}`;
        pauseGate.pause(ms);
        log('throttled', { status: res.status, pauseMs: ms, throttles });
        if (throttles > THROTTLE_BUDGET) {
          return { error: `HTTP ${res.status} after ${throttles} throttled responses`, httpStatus: res.status };
        }
        continue; // a throttle does not use up an attempt
      }
      if (res.status === 408 || res.status === 425 || res.status >= 500) {
        await cancelBody(res);
        attempts += 1;
        counts.retried += 1;
        lastError = `HTTP ${res.status}`;
        await sleep(2_000 * attempts);
        continue;
      }
      if (res.status >= 400 && res.status < 500) {
        // The transient 4xx (408, 425, 429 and throttled 403) returned above. Every other 4xx is
        // permanent for this URL (400, 401, 403 without Retry-After, 451, ...): a retry will not
        // succeed, so the row is terminal ('gone', the nearest accepted status). Not a failure.
        await cancelBody(res);
        return { terminal: 'gone', httpStatus: res.status, error: `HTTP ${res.status}` };
      }
      if (!res.ok) {
        await cancelBody(res);
        return { error: `HTTP ${res.status}`, httpStatus: res.status };
      }
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > MAX_SOURCE_BYTES) {
        await cancelBody(res);
        return { terminal: 'too_large', httpStatus: res.status, error: `declared ${declared} bytes` };
      }
      const body = await readCapped(res, ac, ctl);
      if (body.tooLarge) {
        return { terminal: 'too_large', httpStatus: res.status, error: `over ${MAX_SOURCE_BYTES} bytes` };
      }
      return { buf: body.buf, httpStatus: res.status, contentType: res.headers.get('content-type') };
    } catch (e) {
      attempts += 1;
      counts.retried += 1;
      lastError = ctl.stalled ? 'stall timeout' : ctl.timedOut ? 'timeout' : short(e);
      noteNetError();
      await sleep(2_000 * attempts);
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: lastError, httpStatus: lastStatus };
}

/** Width and height after EXIF rotation: orientations 5-8 swap the axes. */
function rotatedDims(meta, w, h) {
  return meta.orientation && meta.orientation >= 5 && meta.orientation <= 8
    ? { width: h, height: w }
    : { width: w, height: h };
}

/** Decode once, then produce the same outputs as image-processor.service.ts. */
async function transform(buf) {
  let meta;
  try {
    meta = await sharp(buf, { limitInputPixels: false }).metadata();
  } catch (e) {
    return { terminal: 'decode_failed', error: short(e) };
  }
  const srcW = meta.width || 0;
  const srcH = meta.height || 0;
  if (!srcW || !srcH) return { terminal: 'decode_failed', error: 'no dimensions' };
  const dims = rotatedDims(meta, srcW, srcH);
  if (srcW * srcH > MAX_PIXEL_COUNT) {
    return { terminal: 'too_large', ...dims, error: `${srcW}x${srcH} over pixel limit` };
  }
  let raw;
  let info;
  try {
    ({ data: raw, info } = await sharp(buf, { limitInputPixels: MAX_PIXEL_COUNT })
      .rotate()
      .raw()
      .toBuffer({ resolveWithObject: true }));
  } catch (e) {
    return { terminal: 'decode_failed', ...dims, error: short(e) };
  }
  const width = info.width;
  const height = info.height;
  const input = () =>
    sharp(raw, { raw: { width: info.width, height: info.height, channels: info.channels } });
  try {
    const canonical = await input()
      .resize(CANONICAL_MAX, CANONICAL_MAX, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: CANONICAL_QUALITY })
      .toBuffer();

    const variants = {};
    for (const v of VARIANTS) {
      variants[v.suffix] = await input()
        .resize(v.width, v.height, { fit: v.fit, withoutEnlargement: true })
        .webp({ quality: v.quality })
        .toBuffer();
    }

    let dominantColor = null;
    try {
      // Flatten transparency onto white first, so cut-outs are not averaged as black.
      const px = await input()
        .flatten({ background: '#ffffff' })
        .resize(6, 6, { fit: 'cover' })
        .removeAlpha()
        .raw()
        .toBuffer();
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < px.length; i += 3) {
        r += px[i];
        g += px[i + 1];
        b += px[i + 2];
      }
      const n = px.length / 3;
      const hex = (x) => Math.round(x / n).toString(16).padStart(2, '0');
      dominantColor = `#${hex(r)}${hex(g)}${hex(b)}`;
    } catch {
      dominantColor = null;
    }
    return { width, height, canonical, variants, dominantColor };
  } catch (e) {
    return { terminal: 'decode_failed', width, height, error: `encode: ${short(e)}` };
  }
}

function clean(v, max = 500) {
  return v === null || v === undefined ? '' : String(v).replace(/[\t\r\n]+/g, ' ').slice(0, max);
}

// ---- lock, disk, files -----------------------------------------------------

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * True when pid is running a fetch-encode process. A reused pid (an unrelated process) must not
 * block the lock. If the command line cannot be read, the holder is assumed to be an encoder.
 */
function lockHolderIsEncoder(pid) {
  if (process.platform !== 'win32') return true;
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
      { encoding: 'utf8', timeout: 15_000, windowsHide: true },
    );
    return /fetch-encode/.test(out);
  } catch {
    return true;
  }
}

/**
 * Removes a stale encoder lock without a check-then-delete race (MUST 7, review F9). The lock folder
 * is first renamed aside (one atomic rename), then the record that was moved is checked. A complete
 * record (pid and token both read) is stale when the caller has found its pid is not a running encoder.
 * An incomplete record (either field null: the holder crashed between its two writes, or has not written
 * them yet) is stale only after 60 s in the tomb (R3-A). Any other lock was taken by another encoder
 * between the read and the rename: it is renamed back. The only window left is another process creating
 * the lock in the instant between the two renames; the ops doc records it.
 */
function removeStaleLock(wantPid, wantToken) {
  const tomb = `${LOCK}.stale-${LOCK_TOKEN}`;
  try {
    fs.renameSync(LOCK, tomb);
  } catch (e) {
    if (e.code === 'ENOENT') return; // already gone
    throw e;
  }
  const gotPid = readLockField('pid', tomb);
  const gotToken = readLockField('token', tomb);
  const ageTombMs = Date.now() - fs.statSync(tomb).mtimeMs;
  const complete = wantPid !== null && wantToken !== null;
  if (gotPid === wantPid && gotToken === wantToken && (complete || ageTombMs > 60_000)) {
    log('stale-lock-removed', {
      pid: wantPid ? Number(wantPid) : null,
      reason: complete ? 'pid is not a running encoder' : 'incomplete record for over 60 s',
    });
    fs.rmSync(tomb, { recursive: true, force: true });
    return;
  }
  try {
    fs.renameSync(tomb, LOCK);
    log('lock-kept', { pid: gotPid ? Number(gotPid) : null, reason: 'taken by another encoder before the removal' });
  } catch (e) {
    log('lock-restore-failed', { pid: gotPid ? Number(gotPid) : null, tomb, error: short(e) });
  }
}

/**
 * Takes out/encoder.lock.d with mkdir, which is atomic: exactly one process creates it. The owner
 * writes pid and token into it. A lock whose pid is not a running encoder is stale. It is removed
 * only if its pid and token are the same as when they were read (a re-read just before the removal),
 * so a lock taken by another encoder in the meantime is not removed.
 */
function acquireLock() {
  fs.mkdirSync(OUT, { recursive: true });
  // Up to about 100 s of waiting: an incomplete record (empty or one of the two files missing) is removed
  // only after the lock folder is more than 60 s old, so the loop must outlast that (R3-A).
  for (let i = 0; i < 200; i += 1) {
    try {
      fs.mkdirSync(LOCK);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pidText = readLockField('pid');
      const token = readLockField('token');
      if (pidText === null || token === null) {
        // The holder has made the folder but not written its whole record yet, or it crashed in that gap.
        // The values as read are passed on, so removeStaleLock compares them with the moved record. A
        // record that stays incomplete for over a minute is removed.
        const ageMs = fs.existsSync(LOCK) ? Date.now() - fs.statSync(LOCK).mtimeMs : 0;
        if (ageMs > 60_000) {
          removeStaleLock(pidText, token);
        } else {
          sleepSync(500);
        }
        continue;
      }
      const pid = Number(pidText);
      if (pid && pid !== process.pid && pidAlive(pid) && lockHolderIsEncoder(pid)) {
        exitNow(EXIT.locked, `encoder.lock.d held by pid ${pid}`);
        return;
      }
      removeStaleLock(pidText, token);
      continue;
    }
    try {
      fs.writeFileSync(path.join(LOCK, 'pid'), `${process.pid}\n`);
      fs.writeFileSync(path.join(LOCK, 'token'), `${LOCK_TOKEN}\n`);
    } catch (e) {
      fs.rmSync(LOCK, { recursive: true, force: true });
      throw e;
    }
    lockHeld = true;
    return;
  }
  throw new Error('could not take encoder.lock.d');
}

function releaseLock() {
  if (!lockHeld) return;
  lockHeld = false;
  try {
    if (readLockField('token') === LOCK_TOKEN) fs.rmSync(LOCK, { recursive: true, force: true });
  } catch {
    // Best effort at exit: a lock left behind is stale and is removed by the next start.
  }
}

function freeBytes(dir) {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/**
 * Returns false (and asks the run to drain with reason low-disk) when the out drive is below
 * MIN_FREE_BYTES. It is a clean stop, not a fatal error: the manifest is written and the rows
 * already done stay valid, so a run after the space is freed resumes.
 */
function checkDisk() {
  const free = freeBytes(OUT);
  if (free === null) {
    if (!diskUnavailableLogged) {
      log('disk-check-unavailable', { out: OUT });
      diskUnavailableLogged = true;
    }
    return true;
  }
  if (free < MIN_FREE_BYTES) {
    lowDiskMB = Math.round(free / 1048576);
    requestStop('low-disk');
    return false;
  }
  return true;
}

function renameSyncWithRetry(from, to) {
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      if (!RETRY_FS_CODES.has(e.code) || i >= 4) throw e;
      sleepSync(200 * (i + 1));
    }
  }
}

async function renameWithRetry(from, to) {
  for (let i = 0; ; i += 1) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (e) {
      if (!RETRY_FS_CODES.has(e.code) || i >= 4) throw e;
      await sleep(200 * (i + 1));
    }
  }
}

/** Opens a new temp file. A lock error (antivirus, indexer) is retried with the rename backoff. */
async function openWithRetry(file) {
  for (let i = 0; ; i += 1) {
    try {
      return await fs.promises.open(file, 'wx');
    } catch (e) {
      if (!RETRY_FS_CODES.has(e.code) || i >= 4) throw e;
      await sleep(200 * (i + 1));
    }
  }
}

/** Temp name, fsync, rename. The final name only ever holds a complete file. */
async function writeAtomic(finalPath, buf) {
  const tmp = `${finalPath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  let fh = null;
  try {
    fh = await openWithRetry(tmp);
    await fh.writeFile(buf);
    await fh.sync();
    await fh.close();
    fh = null;
    await renameWithRetry(tmp, finalPath);
  } catch (e) {
    if (fh) await fh.close().catch(() => {});
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

function openSyncWithRetry(file) {
  for (let i = 0; ; i += 1) {
    try {
      return fs.openSync(file, 'w');
    } catch (e) {
      if (!RETRY_FS_CODES.has(e.code) || i >= 4) throw e;
      sleepSync(200 * (i + 1));
    }
  }
}

function writeAtomicSync(finalPath, buf) {
  const tmp = `${finalPath}.tmp-${process.pid}`;
  const fd = openSyncWithRetry(tmp);
  try {
    let off = 0;
    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.fsyncSync(fd);
  } catch (e) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  fs.closeSync(fd);
  renameSyncWithRetry(tmp, finalPath);
}

/** The manifest on disk is always a complete rewrite of the in-memory rows. */
function flushManifest() {
  const parts = [`${MANIFEST_HEADER.join('\t')}\n`];
  for (const r of rows.values()) parts.push(r.line);
  writeAtomicSync(MANIFEST, Buffer.from(parts.join(''), 'utf8'));
  dirtyRows = 0;
}

/** A done row is valid only if all five files exist, are non-empty and match the recorded sizes. */
function doneFilesOk(cols) {
  const digest = cols[COL.digest];
  const names = [`${digest}.webp`, ...VARIANTS.map((v) => `${digest}${v.suffix}.webp`)];
  const sizes = ['canonical_bytes', 'thumb_bytes', 'sm_bytes', 'medium_bytes', 'lg_bytes'].map((k) => Number(cols[COL[k]]));
  for (let i = 0; i < names.length; i += 1) {
    try {
      const st = fs.statSync(path.join(FILES_DIR, names[i]));
      if (!st.isFile() || st.size === 0) return false;
      if (sizes[i] > 0 && st.size !== sizes[i]) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Reads the manifest and keeps the rows that can be trusted. Returns the drop counts.
 * Last row per digest wins. A partial last line is ignored. Rows are rewritten on the next flush.
 */
function repairManifest() {
  const dropped = { partial: 0, invalid: 0, duplicate: 0, failed: 0, missingFiles: 0, orphanFiles: 0 };
  const candidates = new Map();
  const existed = fs.existsSync(MANIFEST);
  for (const name of fs.readdirSync(OUT)) {
    if (name.startsWith('manifest.tsv.tmp-')) fs.rmSync(path.join(OUT, name), { force: true });
  }
  if (existed) {
    // No catch here, on purpose. A manifest that exists but cannot be read must stop the run:
    // treating it as empty would drop every done row from the repaired manifest.
    const lines = fs.readFileSync(MANIFEST, 'utf8').split('\n');
    const last = lines.pop();
    if (last !== '') dropped.partial += 1;
    lines.forEach((line, idx) => {
      if (idx === 0 && line === MANIFEST_HEADER.join('\t')) return;
      const cols = line.split('\t');
      if (cols.length !== MANIFEST_COLS || !/^[0-9a-f]{20}$/.test(cols[0]) || !KNOWN_STATUSES.has(cols[1])) {
        dropped.invalid += 1;
        return;
      }
      if (candidates.has(cols[0])) dropped.duplicate += 1;
      candidates.set(cols[0], { cols, line: `${line}\n` });
    });
  }
  const kept = new Map();
  for (const [digest, { cols, line }] of candidates) {
    const status = cols[COL.status];
    if (status === 'done') {
      if (doneFilesOk(cols)) kept.set(digest, { status, line });
      else dropped.missingFiles += 1;
    } else if (TERMINAL_STATUSES.has(status)) {
      kept.set(digest, { status, line });
    } else {
      dropped.failed += 1; // failed rows are fetched again
    }
  }
  const dropAny = Object.values(dropped).some((n) => n > 0);
  if (existed && dropAny) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(MANIFEST, `${MANIFEST}.bak-${stamp}`);
  }
  rows.clear();
  for (const [digest, r] of kept) rows.set(digest, r);
  // Remove WebP files that no kept done row names (leftovers of dropped or interrupted rows).
  fs.mkdirSync(FILES_DIR, { recursive: true });
  for (const name of fs.readdirSync(FILES_DIR)) {
    const m = FILE_NAME_RE.exec(name);
    if (!m) continue;
    if (m[2] || !kept.has(m[1]) || kept.get(m[1]).status !== 'done') {
      fs.rmSync(path.join(FILES_DIR, name), { force: true });
      dropped.orphanFiles += 1;
    }
  }
  return dropped;
}

// ---- rows ------------------------------------------------------------------

/** Adds one final outcome to the block-storm window. Trips the breaker (exit 9) at BLOCK_TRIP. */
function noteOutcome(isBlock) {
  blockWindow.push(isBlock ? 1 : 0);
  if (isBlock) blockInWindow += 1;
  if (blockWindow.length > BLOCK_WINDOW) blockInWindow -= blockWindow.shift();
  blockSuspect = blockInWindow >= BLOCK_SUSPECT;
  if (!blockTripped && isBlock && blockInWindow >= BLOCK_TRIP) {
    blockTripped = true;
    log('block-suspected', { blockInWindow, window: blockWindow.length, http: Object.fromEntries(httpSeen) });
    requestStop('block-suspected');
  }
}

/**
 * Writes a permanent outcome, unless the block-storm rules hold it back. While the window is suspect,
 * a block-class outcome is written as failed (retryable), so the chunk cannot ship clean during a
 * storm. Once the breaker has tripped, a block-class URL gets no row and is fetched again next run.
 */
function settlePermanent(base, isBlock, fields) {
  noteOutcome(isBlock);
  if (isBlock && blockTripped) {
    counts.interrupted += 1;
    return;
  }
  if (isBlock && blockSuspect) {
    recordRow({ ...base, status: 'failed', httpStatus: fields.httpStatus, error: `suspected block: ${fields.error}` });
    return;
  }
  recordRow({ ...base, ...fields });
}

/**
 * Startup pass over out/inflight (review F5). Each marker is a URL whose transform was running when the
 * process ended. Counts one crash per leftover marker, kept in <digest>.crashes. A URL that reaches
 * CRASH_LIMIT crashes is returned for a decode_failed row. The markers are removed here, so a clean run
 * leaves none behind.
 */
function repairInflight() {
  const decided = [];
  fs.mkdirSync(INFLIGHT_DIR, { recursive: true });
  const names = fs.readdirSync(INFLIGHT_DIR);
  for (const name of names) {
    const m = /^([0-9a-f]{20})\.crashes$/.exec(name);
    if (m) crashCounts.set(m[1], Number(fs.readFileSync(path.join(INFLIGHT_DIR, name), 'utf8').trim()) || 0);
  }
  for (const name of names) {
    if (!/^[0-9a-f]{20}$/.test(name)) continue;
    const marker = path.join(INFLIGHT_DIR, name);
    const url = fs.readFileSync(marker, 'utf8').split('\n')[0].replace(/\r/g, '').trim();
    fs.rmSync(marker, { force: true });
    const crashes = (crashCounts.get(name) || 0) + 1;
    if (crashes >= CRASH_LIMIT) {
      decided.push({ digest: name, url, crashes });
      crashCounts.delete(name);
      fs.rmSync(path.join(INFLIGHT_DIR, `${name}.crashes`), { force: true });
    } else {
      crashCounts.set(name, crashes);
      writeAtomicSync(path.join(INFLIGHT_DIR, `${name}.crashes`), Buffer.from(`${crashes}\n`, 'utf8'));
    }
  }
  return decided;
}

function recordRow(row) {
  const values = { ...row, http_status: row.httpStatus ?? row.http_status };
  const line = `${MANIFEST_HEADER.map((k) => clean(values[k], k === 'url' ? Infinity : 500)).join('\t')}\n`;
  if (values.status !== 'failed' && crashCounts.has(values.digest)) {
    crashCounts.delete(values.digest);
    fs.rmSync(path.join(INFLIGHT_DIR, `${values.digest}.crashes`), { force: true });
  }
  rows.set(values.digest, { status: values.status, line });
  counts[values.status] = (counts[values.status] || 0) + 1;
  dirtyRows += 1;
  if (dirtyRows >= FLUSH_EVERY_ROWS) flushManifest();
}

/** Full pipeline for one URL. Throws only for fatal disk errors; every other outcome gets a row or no row. */
async function processUrl(url) {
  const trimmed = url.trim();
  const host = hostOf(trimmed);
  const digest = digestOf(trimmed);
  if (!host) {
    // A line that cannot parse as a URL can never succeed: terminal (out_of_scope), not failed (F3).
    recordRow({ digest, status: 'out_of_scope', url: trimmed, host: 'invalid', error: 'not a URL' });
    return;
  }
  if (OWN_HOSTS.has(host)) {
    counts.skipped_own += 1;
    return;
  }
  const base = { digest, url: trimmed, host };
  if (!isAllowedHostname(host.split(':')[0])) {
    recordRow({ ...base, status: 'out_of_scope', error: 'host is not an eBay image host' });
    return;
  }
  try {
    const src = await fetchSource(trimmed);
    if (src.interrupted) {
      counts.interrupted += 1; // no row: the URL is fetched again on the next run
      return;
    }
    if (src.terminal) {
      settlePermanent(base, BLOCK_HTTP.has(src.httpStatus), {
        status: src.terminal,
        httpStatus: src.httpStatus,
        error: src.error,
      });
      return;
    }
    if (src.error) {
      recordRow({ ...base, status: 'failed', httpStatus: src.httpStatus, error: src.error });
      return;
    }
    if (src.buf.length === 0) {
      // An empty 200 is usually a truncated or empty CDN answer: retryable, not permanent.
      recordRow({ ...base, status: 'failed', httpStatus: src.httpStatus, error: 'empty 200 body' });
      return;
    }
    if (!looksLikeImage(src.buf)) {
      // A 200 whose body is not an image (an HTML error page, for example) cannot become WebP on
      // a retry of the same URL, so it is terminal. It is block-class for the storm breaker.
      settlePermanent(base, true, {
        status: 'decode_failed',
        httpStatus: src.httpStatus,
        error: `not an image (${src.contentType || 'no type'}, ${src.buf.length} bytes)`,
      });
      return;
    }
    // Inflight marker (F5): if this process dies inside the transform, the marker survives and the
    // next startup counts one crash for this URL.
    const marker = path.join(INFLIGHT_DIR, digest);
    fs.writeFileSync(marker, `${trimmed}\n`);
    let t;
    try {
      t = await transformInWorker(src.buf);
    } catch (e) {
      fs.rmSync(marker, { force: true });
      if (!(e instanceof TransformTimeout)) throw e;
      // A timeout is a resource limit, not a property of the image: retryable (M-6).
      log('transform-timeout', { digest, host, timeoutMs: TRANSFORM_TIMEOUT_MS });
      recordRow({ ...base, status: 'failed', httpStatus: src.httpStatus, error: short(e) });
      return;
    }
    fs.rmSync(marker, { force: true });
    if (t.terminal) {
      settlePermanent(base, false, {
        status: t.terminal,
        width: t.width,
        height: t.height,
        httpStatus: src.httpStatus,
        error: t.error,
      });
      return;
    }
    const files = [
      { name: `${digest}.webp`, buf: t.canonical },
      ...VARIANTS.map((v) => ({ name: `${digest}${v.suffix}.webp`, buf: t.variants[v.suffix] })),
    ];
    const results = await Promise.allSettled(
      files.map((f) => writeAtomic(path.join(FILES_DIR, f.name), f.buf)),
    );
    const failures = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
    if (failures.length > 0) {
      // Remove any file that did land, so the folder holds only files of done rows.
      await Promise.allSettled(files.map((f) => fs.promises.rm(path.join(FILES_DIR, f.name), { force: true })));
      const fatal = failures.find(isFatalFs);
      if (fatal) throw fatal;
      recordRow({ ...base, status: 'failed', httpStatus: src.httpStatus, error: `write: ${short(failures[0])}` });
      return;
    }
    noteOutcome(false);
    recordRow({
      ...base,
      status: 'done',
      width: t.width,
      height: t.height,
      canonical_bytes: t.canonical.length,
      thumb_bytes: t.variants._thumb.length,
      sm_bytes: t.variants._sm.length,
      medium_bytes: t.variants._medium.length,
      lg_bytes: t.variants._lg.length,
      dominant_color: t.dominantColor,
      httpStatus: src.httpStatus,
    });
  } catch (e) {
    if (isFatalFs(e)) throw e;
    recordRow({ ...base, status: 'failed', error: `unexpected: ${short(e)}` });
  }
}

// ---- run control -----------------------------------------------------------

function requestStop(reason) {
  if (stopping) return false;
  stopping = true;
  stopReason = reason;
  stopAt = Date.now();
  log('stop-requested', { reason });
  return true;
}

function exitNow(code, reason) {
  if (!finalized) {
    finalized = true;
    if (manifestReady && dirtyRows > 0) {
      try {
        flushManifest();
      } catch (e) {
        log('flush-failed-at-exit', { error: short(e) });
      }
    }
  }
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  log('exit', { code, reason, processed, of: todoCount, inFlight, rssMB: rssMB() });
  releaseLock();
  process.exit(code);
}

function fatalCrash(reason, e) {
  log('fatal', { reason, error: short(e) });
  exitNow(EXIT.uncaught, reason);
}

/**
 * Runs on every heartbeat tick (30 s). A gone parent drains the run, as does the out/encoder.stop
 * file the driver writes when driver.stop is present. Free space is checked here too.
 */
function watchTick() {
  if (!stopping && !pidAlive(PARENT_PID)) requestStop('parent-gone');
  if (!stopping && fs.existsSync(STOP_FILE)) requestStop('stop-file');
  if (!stopping) checkDisk();
}

function startHeartbeat() {
  heartbeatTimer = setInterval(() => {
    watchTick();
    if (dirtyRows > 0) {
      try {
        flushManifest();
      } catch (e) {
        if (isFatalFs(e)) {
          fatalError = e;
          requestStop('fatal-fs');
        } else {
          log('flush-error', { error: short(e) });
        }
      }
    }
    log('heartbeat', {
      processed,
      of: todoCount,
      perSec: perSec(),
      inFlight,
      counts: { ...counts },
      rssMB: rssMB(),
      sinceProgressSec: Math.round((Date.now() - lastProgressAt) / 1000),
      paused: Date.now() < pauseGate.until,
      pauseUntil: pauseGate.until > Date.now() ? new Date(pauseGate.until).toISOString() : null,
      pauseSpentSec: Math.round(pauseGate.spentMs / 1000),
      http: Object.fromEntries(httpSeen),
      blocksInWindow: blockInWindow,
      blockSuspect,
      blockTripped,
      stopping,
    });
  }, HEARTBEAT_MS);
}

function readTodo() {
  const todo = [];
  const seenUrls = new Set();
  // No catch: an unreadable input must fail the run, never look like an empty chunk.
  const input = fs.readFileSync(INPUT, 'utf8');
  for (const line of input.split('\n')) {
    const url = line.trim();
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    const r = rows.get(digestOf(url));
    if (r && (r.status === 'done' || TERMINAL_STATUSES.has(r.status))) {
      counts.resumed += 1;
      continue;
    }
    todo.push(url);
    if (todo.length >= LIMIT) break;
  }
  return todo;
}

async function main() {
  acquireLock();
  if (!checkDisk()) exitNow(EXIT.lowDisk, `low-disk: ${lowDiskMB} MB free on the out drive at start`);
  let dropped;
  try {
    dropped = repairManifest();
  } catch (e) {
    // Stops the run with a clear reason: the manifest could not be read or repaired.
    log('fatal', { reason: 'manifest-repair', out: OUT, error: short(e) });
    exitNow(EXIT.uncaught, 'manifest-repair');
    return;
  }
  manifestReady = true;
  flushManifest();
  let crashDecided = [];
  try {
    crashDecided = repairInflight();
  } catch (e) {
    log('fatal', { reason: 'inflight-repair', out: OUT, error: short(e) });
    exitNow(EXIT.uncaught, 'inflight-repair');
    return;
  }
  for (const d of crashDecided) {
    log('crash-suspect', { digest: d.digest, crashes: d.crashes });
    recordRow({
      digest: d.digest,
      status: 'decode_failed',
      url: d.url,
      host: hostOf(d.url) || 'invalid',
      error: `transform ended the encoder process ${d.crashes} times (crash suspect)`,
    });
  }
  if (crashDecided.length > 0) flushManifest();
  const todo = readTodo();
  todoCount = todo.length;
  log('start', {
    input: INPUT,
    out: OUT,
    toProcess: todo.length,
    resumed: counts.resumed,
    maxRps: MAX_RPS,
    fetchConcurrency: FETCH_CONCURRENCY,
    requestedFetchConcurrency: REQUESTED_FETCH_CONCURRENCY,
    parentPid: PARENT_PID,
    threads: THREADS,
    requestTimeoutS: REQUEST_TIMEOUT_MS / 1000,
    stallTimeoutS: STALL_TIMEOUT_MS / 1000,
    repair: dropped,
  });
  startHeartbeat();

  let next = 0;
  const workers = Array.from({ length: Math.min(FETCH_CONCURRENCY, todo.length) }, async () => {
    while (!stopping) {
      const i = next++;
      if (i >= todo.length) return;
      inFlight += 1;
      try {
        await processUrl(todo[i]);
        processed += 1;
        lastProgressAt = Date.now();
        if (processed % 500 === 0) {
          log('progress', { processed, of: todo.length, perSec: perSec(), counts: { ...counts }, rssMB: rssMB() });
        }
        if (processed % DISK_CHECK_EVERY === 0) checkDisk();
      } catch (e) {
        if (isFatalFs(e)) {
          fatalError = e;
          requestStop('fatal-fs');
          return;
        }
        counts.worker_error += 1;
        log('worker-error', { error: short(e) });
      } finally {
        inFlight -= 1;
      }
    }
  });

  const allDone = Promise.all(workers).then(() => undefined, () => undefined);
  await new Promise((resolve) => {
    const watch = setInterval(() => {
      if (stopping && Date.now() - stopAt > DRAIN_MS) {
        log('drain-timeout', { inFlight });
        finish();
      }
    }, 500);
    function finish() {
      clearInterval(watch);
      resolve();
    }
    allDone.then(finish);
  });

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  try {
    flushManifest();
  } catch (e) {
    if (!fatalError) fatalError = e;
  }
  if (fatalError) stopping = true;
  const doneRows = [...rows.values()].filter((r) => r.status === 'done').length;
  log('finished', {
    stopped: stopping,
    reason: stopReason,
    lowDiskMB,
    fatal: fatalError ? short(fatalError) : null,
    processed,
    of: todo.length,
    inFlight,
    counts: { ...counts },
    doneRows,
    manifestRows: rows.size,
    http: Object.fromEntries(httpSeen),
    blocksInWindow: blockInWindow,
    blockTripped,
    pauseSpentSec: Math.round(pauseGate.spentMs / 1000),
    elapsedSec: Math.round((Date.now() - t0) / 1000),
  });
  if (fatalError) exitNow(EXIT.fatal, `fatal: ${short(fatalError)}`);
  if (stopping && stopReason === 'network-outage') exitNow(EXIT.network, 'network outage: the run was stopped');
  if (stopping && stopReason === 'low-disk') exitNow(EXIT.lowDisk, `low-disk: ${lowDiskMB} MB free on the out drive`);
  if (stopping && stopReason === 'block-suspected') {
    exitNow(EXIT.blockSuspected, 'block-suspected: a storm of 401, 403, 407, 451 or HTML responses; the run stopped');
  }
  if (stopping && stopReason === 'pause-budget') exitNow(EXIT.pauseBudget, 'pause-budget: the run-wide pause budget is used up');
  if (stopping) exitNow(EXIT.stopped, stopReason);
  if (processed >= 100 && counts.failed > processed / 2) {
    exitNow(EXIT.mostlyFailed, 'more than half of the URLs failed');
  }
  exitNow(EXIT.finished, 'finished');
}

if (IS_TRANSFORM_WORKER) {
  startTransformWorker();
} else {
  process.on('uncaughtException', (e) => fatalCrash('uncaughtException', e));
  process.on('unhandledRejection', (e) => fatalCrash('unhandledRejection', e));
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      if (stopping) exitNow(EXIT.stopped, `${sig} while stopping: forced exit`);
      requestStop(sig);
    });
  }

  main().catch((e) => {
    if (isFatalFs(e)) {
      log('fatal', { reason: 'disk', error: short(e) });
      exitNow(EXIT.fatal, 'fatal disk error');
    } else {
      fatalCrash('main', e);
    }
  });
}
