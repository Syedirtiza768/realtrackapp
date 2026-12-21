'use strict';
/**
 * Copies eBay listing photos into the app's S3 bucket as WebP variants.
 *
 * Reads listings from ebay_published_listings (default: active and out-of-stock),
 * downloads each eBay-hosted image URL once, and writes the variants that
 * backend/src/storage/image-processor.service.ts writes:
 *   <digest>.webp           canonical, max 2048 px, q85
 *   <digest>_thumb.webp     200x200 cover, q75
 *   <digest>_sm.webp        320 inside, q78
 *   <digest>_medium.webp    800 inside, q80
 *   <digest>_lg.webp        1200 inside, q82
 * <digest> = first 20 hex chars of sha256(source URL), under
 * <AWS_S3_PREFIX>catalog-images/ebay-copy/.
 *
 * Scope: only hosts under ebayimg.com and ebaystatic.com are fetched. Other
 * external hosts (for example supplier CDNs) are recorded as out_of_scope and
 * not copied. Our own bucket and app host are skipped.
 *
 * State lives in ebay_image_copies (one row per URL) and ebay_image_copy_runs
 * (one row per run). ebay_published_listings is only read.
 *
 * Phases, in order:
 *   scan   walks listings by id from the stored cursor. New URLs are fetched.
 *   tail   walks listings updated since this run started, so listings that
 *          were inserted behind the scan cursor are still copied.
 *   retry  revisits rows left failed or in_progress with attempts < 5.
 * Each URL is marked in_progress (attempts +1) immediately before its first
 * fetch. A crash therefore costs one attempt, and a URL that crashes the
 * process five times is parked as failed. Terminal rows (done, gone,
 * too_large, decode_failed, out_of_scope) are never fetched again or
 * downgraded.
 *
 * Stopping: SIGTERM stops new work at once. Work already started finishes
 * within the fetch and upload timeouts (up to about 3 minutes in the worst
 * case), so stop with `docker stop -t 180`. A URL stopped before its fetch
 * starts is returned to failed with its attempt refunded. A global advisory
 * lock stops two copy processes running at once.
 *
 * Usage (inside the backend image; see docs/operations/ebay-image-copy.md):
 *   node copy-ebay-images.cjs --run-id pilot --limit-listings 1000
 *   node copy-ebay-images.cjs --run-id full
 *   node copy-ebay-images.cjs --run-id full --retry-only
 * Options:
 *   --run-id <id>           required; lowercase letters, digits, dashes
 *   --statuses <csv>        default active,out_of_stock
 *   --limit-listings <n>    stop the scan after n listings (no tail or retry)
 *   --concurrency <n>       parallel workers, 1-4 (default 4; 4 is the cap for the 768 MB container)
 *   --max-rps <n>           eBay image requests per second, 1-50 (default 8)
 *   --batch-listings <n>    listings per scan batch, 10-1000 (default 100)
 *   --retry-only            run only the retry phase
 *
 * Environment (same names as the backend): DB_HOST DB_PORT DB_NAME DB_USER
 * DB_PASSWORD, AWS_S3_BUCKET (or S3_BUCKET), AWS_S3_PREFIX (or S3_PREFIX),
 * AWS_S3_REGION (or S3_REGION), AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY.
 * Needs NODE_PATH=/app/node_modules when run from the backend image.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const sharp = require('sharp');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

// One libvips thread: the host has 2 vCPUs shared with the live backend.
sharp.concurrency(1);
sharp.cache({ memory: 32, files: 0, items: 50 });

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
const FETCH_TIMEOUT_MS = 30_000;
const FETCH_ATTEMPTS = 3;
const PUT_TIMEOUT_MS = 60_000;
const ATTEMPTS_MAX = 5;
const MAX_CONCURRENCY = 4;
const MAX_PAUSE_MS = 600_000;
const USER_AGENT = 'image-fetch/1.0';
const FLUSH_EVERY = 50;
const LOCK_KEY = 'ebay-image-copy';
const ALLOWED_DOMAINS = ['ebayimg.com', 'ebaystatic.com'];
const TERMINAL_STATUSES = ['done', 'gone', 'too_large', 'decode_failed', 'out_of_scope'];
const TERMINAL_SQL = TERMINAL_STATUSES.map((s) => `'${s}'`).join(',');
const ROW_COLUMNS = [
  'source_digest',
  'source_url',
  'source_host',
  'status',
  's3_key',
  'width',
  'height',
  'canonical_bytes',
  'thumb_bytes',
  'sm_bytes',
  'medium_bytes',
  'lg_bytes',
  'dominant_color',
  'http_status',
  'attempts',
  'last_error',
];

const env = process.env;
const BUCKET = (env.AWS_S3_BUCKET || env.S3_BUCKET || '').trim();
const REGION = (env.AWS_S3_REGION || env.S3_REGION || 'us-east-1').trim();
const PREFIX = normalisePrefix(env.AWS_S3_PREFIX || env.S3_PREFIX || '');
// Our own images are already in the bucket or served by the app: never re-copied.
const OWN_HOSTS = new Set(
  [
    BUCKET && `${BUCKET}.s3.amazonaws.com`,
    BUCKET && `${BUCKET}.s3.${REGION}.amazonaws.com`,
    'solarrisebackupbucket.s3.amazonaws.com',
    'app.omnicoreholding.com',
  ].filter(Boolean),
);

let s3 = null;
let stopping = false;

const pauseGate = {
  until: 0,
  pause(ms) {
    const safe = Number.isFinite(ms) ? Math.max(ms, 0) : 30_000;
    this.until = Math.max(this.until, Date.now() + safe);
  },
  async wait() {
    while (!stopping && Date.now() < this.until) {
      await sleep(Math.min(1000, this.until - Date.now()));
    }
  },
};

const pace = {
  next: 0,
  gapMs: 125,
  async take() {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gapMs;
    if (at > now) await sleep(at - now);
  },
};

function required(name) {
  const v = (env[name] || '').trim();
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

function normalisePrefix(p) {
  const t = p.trim().replace(/^\/+/, '');
  if (!t) return '';
  return t.endsWith('/') ? t : `${t}/`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function short(e) {
  return String((e && (e.message || e)) || 'unknown error')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

function log(event, data = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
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

async function cancelBody(res) {
  try {
    await res.body?.cancel();
  } catch {
    // ignore
  }
}

/** Reads the body but stops as soon as it passes the byte cap. */
async function readCapped(res) {
  if (!res.body) return { buf: Buffer.alloc(0) };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_SOURCE_BYTES) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      return { tooLarge: true };
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return { buf: Buffer.concat(chunks, total) };
}

/**
 * Pause length for a throttled response. Honours Retry-After as seconds or as
 * an HTTP date, never less than 5 s, never more than MAX_PAUSE_MS.
 */
function throttlePauseMs(res, attempt) {
  const header = (res.headers.get('retry-after') || '').trim();
  let ms = NaN;
  if (/^\d+$/.test(header)) {
    ms = Number(header) * 1000;
  } else if (header) {
    const t = Date.parse(header);
    if (Number.isFinite(t)) ms = t - Date.now();
  }
  const fallback = 30_000 * attempt;
  const wanted = Number.isFinite(ms) ? ms : fallback;
  return Math.min(Math.max(wanted, 5_000), MAX_PAUSE_MS);
}

/**
 * Download one source image. Returns { buf, httpStatus, contentType } on
 * success; { terminal, httpStatus, error } for permanent outcomes;
 * { interrupted: true } if a stop arrived before the first request; or
 * { error, httpStatus } when this pass's attempts are used up.
 */
async function fetchSource(url) {
  let lastError = 'unknown';
  let lastStatus = null;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    if (stopping) return { interrupted: true };
    await pauseGate.wait();
    await pace.take();
    await pauseGate.wait();
    if (stopping) return { interrupted: true };
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { 'User-Agent': USER_AGENT, Accept: 'image/*' },
      });
      lastStatus = res.status;
      if (res.url) {
        const finalHost = (hostOf(res.url) || '').split(':')[0];
        if (!isAllowedHostname(finalHost)) {
          await cancelBody(res);
          return { terminal: 'out_of_scope', httpStatus: res.status, error: `redirected to ${finalHost}` };
        }
      }
      if (res.status === 404 || res.status === 410) {
        await cancelBody(res);
        return { terminal: 'gone', httpStatus: res.status, error: `HTTP ${res.status}` };
      }
      if (res.status === 429 || res.status === 503) {
        // Throttling: pause every worker, then retry this URL.
        const ms = throttlePauseMs(res, attempt);
        await cancelBody(res);
        lastError = `HTTP ${res.status}`;
        pauseGate.pause(ms);
        continue;
      }
      if (res.status >= 500) {
        await cancelBody(res);
        lastError = `HTTP ${res.status}`;
        await sleep(2_000 * attempt);
        continue;
      }
      if (!res.ok) {
        // 403 and other 4xx: this URL only. No global pause.
        await cancelBody(res);
        return { error: `HTTP ${res.status}`, httpStatus: res.status };
      }
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > MAX_SOURCE_BYTES) {
        await cancelBody(res);
        return { terminal: 'too_large', httpStatus: res.status, error: `declared ${declared} bytes` };
      }
      const body = await readCapped(res);
      if (body.tooLarge) {
        return { terminal: 'too_large', httpStatus: res.status, error: `over ${MAX_SOURCE_BYTES} bytes` };
      }
      return { buf: body.buf, httpStatus: res.status, contentType: res.headers.get('content-type') };
    } catch (e) {
      lastError = e && e.name === 'TimeoutError' ? 'timeout' : short(e);
      await sleep(2_000 * attempt);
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

/**
 * Decode once, then produce the same outputs as image-processor.service.ts.
 * width and height are the stored image's size after EXIF rotation.
 */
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

async function putWebp(key, body) {
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: 'image/webp',
      CacheControl: 'public, max-age=31536000, immutable',
    }),
    { abortSignal: AbortSignal.timeout(PUT_TIMEOUT_MS) },
  );
}

/** Full pipeline for one URL that has been marked in_progress. Never throws. */
async function copyOne(item) {
  const base = { digest: item.digest, url: item.url, host: item.host, attempts: item.attempts };
  try {
    const src = await fetchSource(item.url);
    if (src.interrupted) return { ...base, status: 'interrupted' };
    if (src.terminal) {
      return { ...base, status: src.terminal, width: src.width ?? null, height: src.height ?? null, httpStatus: src.httpStatus ?? null, error: src.error };
    }
    if (src.error) {
      return { ...base, status: 'failed', httpStatus: src.httpStatus ?? null, error: src.error };
    }
    if (!looksLikeImage(src.buf)) {
      return {
        ...base,
        status: 'failed',
        httpStatus: src.httpStatus,
        error: `not an image (${src.contentType || 'no type'}, ${src.buf.length} bytes)`,
      };
    }
    const t = await transform(src.buf);
    src.buf = null; // free the download before the uploads
    if (t.terminal) {
      return {
        ...base,
        status: t.terminal,
        width: t.width ?? null,
        height: t.height ?? null,
        httpStatus: src.httpStatus,
        error: t.error,
      };
    }
    const keyBase = `${PREFIX}catalog-images/ebay-copy/${item.digest}`;
    try {
      await Promise.all([
        putWebp(`${keyBase}.webp`, t.canonical),
        ...VARIANTS.map((v) => putWebp(`${keyBase}${v.suffix}.webp`, t.variants[v.suffix])),
      ]);
    } catch (e) {
      return { ...base, status: 'failed', httpStatus: src.httpStatus, error: `s3: ${short(e)}` };
    }
    return {
      ...base,
      status: 'done',
      s3Key: `${keyBase}.webp`,
      width: t.width,
      height: t.height,
      bytes: {
        canonical: t.canonical.length,
        thumb: t.variants._thumb.length,
        sm: t.variants._sm.length,
        medium: t.variants._medium.length,
        lg: t.variants._lg.length,
      },
      dominantColor: t.dominantColor,
      httpStatus: src.httpStatus,
      error: null,
    };
  } catch (e) {
    return { ...base, status: 'failed', error: `unexpected: ${short(e)}` };
  }
}

async function loadExisting(db, digests) {
  const found = new Map();
  for (let i = 0; i < digests.length; i += 2000) {
    const { rows } = await db.query(
      `SELECT source_digest, status, attempts FROM ebay_image_copies
       WHERE source_digest = ANY($1::varchar[])`,
      [digests.slice(i, i + 2000)],
    );
    for (const r of rows) found.set(r.source_digest, r);
  }
  return found;
}

/**
 * Marks URLs in_progress and bumps attempts. Returns digest -> attempts for
 * the URLs that were marked. URLs already in a terminal state are not marked.
 */
async function markInProgress(db, items) {
  const attempts = new Map();
  if (!items.length) return attempts;
  const params = [];
  const tuples = items.map((it) => {
    const values = [it.digest, it.url, it.host];
    const ph = values.map((v) => {
      params.push(v);
      return `$${params.length}`;
    });
    return `(${ph.join(',')}, 'in_progress', 1)`;
  });
  const { rows } = await db.query(
    `INSERT INTO ebay_image_copies (source_digest, source_url, source_host, status, attempts)
     VALUES ${tuples.join(',')}
     ON CONFLICT (source_digest) DO UPDATE SET
       status = 'in_progress',
       attempts = ebay_image_copies.attempts + 1,
       updated_at = now()
     WHERE ebay_image_copies.status NOT IN (${TERMINAL_SQL})
     RETURNING source_digest, attempts`,
    params,
  );
  for (const r of rows) attempts.set(r.source_digest, r.attempts);
  return attempts;
}

/** Writes outcomes and bumps the run's counters. Never downgrades a terminal row. */
async function writeRows(db, runId, rows, session) {
  const interrupted = rows.filter((r) => r.status === 'interrupted');
  for (const r of interrupted) {
    // The fetch never started: give the attempt back and leave the row retryable.
    await db.query(
      `UPDATE ebay_image_copies
       SET status = 'failed', attempts = GREATEST(attempts - 1, 0),
           last_error = 'stopped before fetch', updated_at = now()
       WHERE source_digest = $1 AND status = 'in_progress'`,
      [r.digest],
    );
    session.interrupted++;
  }
  const outcomes = rows.filter((r) => r.status !== 'interrupted');
  for (let i = 0; i < outcomes.length; i += 200) {
    const chunk = outcomes.slice(i, i + 200);
    const params = [];
    const tuples = chunk.map((r) => {
      const b = r.bytes || {};
      const values = [
        r.digest,
        r.url,
        r.host.slice(0, 255),
        r.status,
        r.s3Key ?? null,
        r.width ?? null,
        r.height ?? null,
        b.canonical ?? null,
        b.thumb ?? null,
        b.sm ?? null,
        b.medium ?? null,
        b.lg ?? null,
        r.dominantColor ?? null,
        r.httpStatus ?? null,
        r.attempts,
        r.error ? String(r.error).slice(0, 500) : null,
      ];
      const ph = values.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return `(${ph.join(',')})`;
    });
    await db.query(
      `INSERT INTO ebay_image_copies (${ROW_COLUMNS.join(',')})
       VALUES ${tuples.join(',')}
       ON CONFLICT (source_digest) DO UPDATE SET
         source_url = EXCLUDED.source_url,
         source_host = EXCLUDED.source_host,
         status = EXCLUDED.status,
         s3_key = EXCLUDED.s3_key,
         width = EXCLUDED.width,
         height = EXCLUDED.height,
         canonical_bytes = EXCLUDED.canonical_bytes,
         thumb_bytes = EXCLUDED.thumb_bytes,
         sm_bytes = EXCLUDED.sm_bytes,
         medium_bytes = EXCLUDED.medium_bytes,
         lg_bytes = EXCLUDED.lg_bytes,
         dominant_color = EXCLUDED.dominant_color,
         http_status = EXCLUDED.http_status,
         attempts = EXCLUDED.attempts,
         last_error = EXCLUDED.last_error,
         updated_at = now()
       WHERE ebay_image_copies.status NOT IN (${TERMINAL_SQL})`,
      params,
    );
    let done = 0;
    let failed = 0;
    for (const r of chunk) {
      if (r.status === 'done') {
        done++;
        session.bytes += Object.values(r.bytes || {}).reduce((a, b) => a + b, 0);
      } else if (r.status === 'failed') {
        failed++;
      } else if (r.status === 'out_of_scope') {
        session.outOfScope++;
      } else {
        session.terminal++;
      }
    }
    session.done += done;
    session.failed += failed;
    await db.query(
      `UPDATE ebay_image_copy_runs
       SET images_done = images_done + $2, images_failed = images_failed + $3, updated_at = now()
       WHERE run_id = $1`,
      [runId, done, failed],
    );
  }
}

/** Runs fn over items with a fixed number of workers. Stops taking items once stopping is set. */
async function runPool(items, concurrency, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!stopping) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

/** Collects outcomes and writes them every FLUSH_EVERY, one write at a time. */
function makeSink(db, runId, session) {
  const sink = { pending: [], writing: Promise.resolve() };
  sink.flush = () => {
    const rows = sink.pending.splice(0);
    if (rows.length) {
      sink.writing = sink.writing.then(() => writeRows(db, runId, rows, session));
    }
    return sink.writing;
  };
  sink.push = async (result) => {
    sink.pending.push(result);
    if (sink.pending.length >= FLUSH_EVERY) await sink.flush();
  };
  return sink;
}

/** One item: out_of_scope is recorded without a fetch; everything else is marked, then fetched. */
async function processItem(ctx, item) {
  if (stopping) return;
  if (item.outOfScope) {
    await ctx.sink.push({
      digest: item.digest,
      url: item.url,
      host: item.host,
      status: 'out_of_scope',
      attempts: 0,
      error: 'host is not an eBay image host',
    });
    return;
  }
  const attempts = await markInProgress(ctx.db, [item]);
  if (!attempts.has(item.digest)) return; // already terminal, or taken by another row
  const result = await copyOne({ ...item, attempts: attempts.get(item.digest) });
  ctx.session.images++;
  await ctx.sink.push(result);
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

function intArg(args, name, def, lo, hi) {
  if (args[name] === undefined) return def;
  const n = Number(args[name]);
  if (!Number.isInteger(n) || n < lo || n > hi) {
    throw new Error(`--${name} must be a whole number from ${lo} to ${hi}`);
  }
  return n;
}

/**
 * Walks listings in id order from `cursor`. With `since`, only listings
 * updated at or after that time are walked (the tail phase), with no cursor
 * stored on the run.
 */
async function scanPhase(ctx, opts) {
  const { db, runId, session, statuses, batchListings, limitListings, since, storeIds } = opts;
  let cursor = opts.cursor ?? null;
  const sink = ctx.sink;
  for (;;) {
    if (stopping) return 'stopped';
    if (session.listings >= limitListings) return 'limit';
    const take = Math.min(batchListings, limitListings - session.listings);
    const { rows } = await db.query(
      `SELECT id, image_urls FROM ebay_published_listings
       WHERE listing_status = ANY($1::varchar[])
         AND CASE WHEN jsonb_typeof(image_urls) = 'array'
                  THEN jsonb_array_length(image_urls) > 0 ELSE false END
         AND ($2::uuid IS NULL OR id > $2::uuid)
         AND ($4::timestamptz IS NULL OR updated_at >= $4::timestamptz)
         AND ($5::uuid[] IS NULL OR store_id = ANY($5::uuid[]))
       ORDER BY id
       LIMIT $3`,
      [statuses, cursor, take, since ?? null, storeIds ?? null],
    );
    if (rows.length === 0) return 'exhausted';

    const wanted = new Map();
    for (const row of rows) {
      for (const raw of row.image_urls) {
        if (typeof raw !== 'string') continue;
        const url = raw.trim();
        if (!/^https?:\/\//i.test(url)) continue;
        const host = hostOf(url);
        if (!host) continue;
        if (OWN_HOSTS.has(host)) {
          session.ownSkipped++;
          continue;
        }
        const digest = digestOf(url);
        if (!wanted.has(digest)) {
          wanted.set(digest, { digest, url, host, outOfScope: !isAllowedHostname(host.split(':')[0]) });
        }
      }
    }

    // Only URLs with no row yet are new. Existing rows belong to the retry phase.
    const existing = await loadExisting(db, [...wanted.keys()]);
    const fresh = [...wanted.values()].filter((w) => !existing.has(w.digest));
    session.skipped += wanted.size - fresh.length;

    await runPool(fresh, ctx.concurrency, (item) => processItem(ctx, item));
    await sink.flush();

    if (stopping) {
      log('stopped-mid-batch', { runId, phase: opts.phase });
      return 'stopped';
    }

    session.listings += rows.length;
    cursor = rows[rows.length - 1].id; // in memory for both phases; stored on the run only for scan
    if (!since) {
      await db.query(
        `UPDATE ebay_image_copy_runs SET cursor_listing_id = $2, listings_done = listings_done + $3, updated_at = now()
         WHERE run_id = $1`,
        [runId, cursor, rows.length],
      );
    }

    const elapsed = (Date.now() - ctx.t0) / 1000;
    log('batch', {
      runId,
      phase: opts.phase,
      listings: session.listings,
      listingsPerSec: +(session.listings / elapsed).toFixed(2),
      imagesPerSec: +(session.images / elapsed).toFixed(2),
      newUrls: fresh.length,
      done: session.done,
      failed: session.failed,
      outOfScope: session.outOfScope,
      skippedExisting: session.skipped,
      ownSkipped: session.ownSkipped,
      gbWritten: +(session.bytes / 1e9).toFixed(3),
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
      cursor,
    });

    if (rows.length < take) return 'exhausted';
  }
}

async function retryPhase(ctx) {
  const { db, runId, session } = ctx;
  // A row still in_progress with its attempts used up crashed the process
  // every time it was tried. Park it as failed so it is visible and not retried.
  await db.query(
    `UPDATE ebay_image_copies
     SET status = 'failed', last_error = COALESCE(last_error, 'attempts used up while in progress'), updated_at = now()
     WHERE status = 'in_progress' AND attempts >= $1`,
    [ATTEMPTS_MAX],
  );
  let afterDigest = '';
  let retried = 0;
  for (;;) {
    if (stopping) return 'stopped';
    const { rows } = await db.query(
      `SELECT source_digest, source_url, source_host FROM ebay_image_copies
       WHERE status IN ('failed', 'in_progress')
         AND attempts < $1
         AND source_digest > $2
       ORDER BY source_digest
       LIMIT 300`,
      [ATTEMPTS_MAX, afterDigest],
    );
    if (rows.length === 0) break;
    afterDigest = rows[rows.length - 1].source_digest;
    const items = rows.map((r) => ({ digest: r.source_digest, url: r.source_url, host: r.source_host, outOfScope: false }));
    await runPool(items, ctx.concurrency, (item) => processItem(ctx, item));
    await ctx.sink.flush();
    retried += items.length;
    log('retry-batch', {
      runId,
      retried,
      done: session.done,
      failed: session.failed,
      elapsedSec: Math.round((Date.now() - ctx.t0) / 1000),
    });
  }
  return stopping ? 'stopped' : 'done';
}

/**
 * Ingest mode. Reads a chunk folder written by local/fetch-encode.cjs
 * (manifest.tsv plus catalog-images/ebay-copy/*.webp), uploads the five WebP
 * files of each done row to S3, and writes the rows. Same rules as the scan:
 * terminal rows are never downgraded, and a re-run rewrites the same keys.
 */
async function ingestPhase(ctx, dir, putConcurrency) {
  const { db, runId, session } = ctx;
  const lines = fs.readFileSync(path.join(dir, 'manifest.tsv'), 'utf8').split('\n').filter((l) => l.length > 0);
  const header = lines.shift().split('\t');
  const rows = lines.map((line) => {
    const cols = line.split('\t');
    const o = {};
    header.forEach((h, i) => {
      o[h] = cols[i] ?? '';
    });
    return o;
  });
  log('start', { mode: 'ingest', runId, dir, rows: rows.length, putConcurrency });

  const localDir = path.join(dir, 'catalog-images', 'ebay-copy');
  const numOrNull = (v) => (v === '' || v === undefined ? null : Number(v));
  const results = [];
  const doneRows = rows.filter((r) => r.status === 'done');
  for (const r of rows) {
    if (r.status === 'done') continue;
    results.push({
      digest: r.digest,
      url: r.url,
      host: (r.host || 'unknown').slice(0, 255),
      status: r.status,
      width: numOrNull(r.width),
      height: numOrNull(r.height),
      dominantColor: null,
      httpStatus: numOrNull(r.http_status),
      attempts: 1,
      error: r.error || null,
    });
  }

  await runPool(doneRows, putConcurrency, async (r) => {
    const names = ['', ...VARIANTS.map((v) => v.suffix)].map((s) => `${r.digest}${s}.webp`);
    let bufs;
    try {
      bufs = await Promise.all(names.map((n) => fs.promises.readFile(path.join(localDir, n))));
    } catch (e) {
      results.push({ digest: r.digest, url: r.url, host: r.host, status: 'failed', attempts: 1, error: `files missing: ${short(e)}` });
      return;
    }
    const keyBase = `${PREFIX}catalog-images/ebay-copy/${r.digest}`;
    try {
      await Promise.all(names.map((n, i) => putWebp(`${PREFIX}catalog-images/ebay-copy/${n}`, bufs[i])));
    } catch (e) {
      results.push({ digest: r.digest, url: r.url, host: r.host, status: 'failed', attempts: 1, error: `s3: ${short(e)}` });
      return;
    }
    results.push({
      digest: r.digest,
      url: r.url,
      host: r.host.slice(0, 255),
      status: 'done',
      s3Key: `${keyBase}.webp`,
      width: numOrNull(r.width),
      height: numOrNull(r.height),
      bytes: {
        canonical: bufs[0].length,
        thumb: bufs[1].length,
        sm: bufs[2].length,
        medium: bufs[3].length,
        lg: bufs[4].length,
      },
      dominantColor: r.dominant_color || null,
      httpStatus: numOrNull(r.http_status),
      attempts: 1,
      error: null,
    });
  });

  await writeRows(db, runId, results, session);
  return { rows: rows.length, uploaded: results.filter((x) => x.status === 'done').length, stopped: stopping };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const runId = args['run-id'];
  if (!runId || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(runId)) {
    throw new Error('--run-id is required (lowercase letters, digits, dashes)');
  }
  if (!BUCKET) throw new Error('Missing AWS_S3_BUCKET (or S3_BUCKET)');
  if (!PREFIX && env.ALLOW_ROOT_PREFIX !== '1') {
    throw new Error('No AWS_S3_PREFIX / S3_PREFIX set: refusing to write to the bucket root (set ALLOW_ROOT_PREFIX=1 to override)');
  }
  const statuses = (args.statuses || 'active,out_of_stock')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const storeNames = args['store-names']
    ? args['store-names'].split(',').map((s) => s.trim()).filter(Boolean)
    : null;
  const limitListings =
    args['limit-listings'] !== undefined ? intArg(args, 'limit-listings', 0, 1, 1e9) : Infinity;
  const concurrency = intArg(args, 'concurrency', MAX_CONCURRENCY, 1, MAX_CONCURRENCY);
  const maxRps = intArg(args, 'max-rps', 8, 1, 50);
  const batchListings = intArg(args, 'batch-listings', 100, 10, 1000);
  const retryOnly = args['retry-only'] === 'true';
  const ingestDir = args['ingest'] && args['ingest'] !== 'true' ? args['ingest'] : null;
  if (args['ingest'] === 'true') throw new Error('--ingest needs a folder path');
  const putConcurrency = intArg(args, 'put-concurrency', 12, 1, 16);
  pace.gapMs = Math.max(1, Math.round(1000 / maxRps));

  s3 = new S3Client({
    region: REGION,
    ...(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
      ? { credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY } }
      : {}),
  });

  const raw = new Client({
    host: required('DB_HOST'),
    port: Number(env.DB_PORT || 5432),
    database: required('DB_NAME'),
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
    application_name: 'ebay-image-copy',
    statement_timeout: 120_000,
  });
  await raw.connect();
  // One connection, one query at a time. Workers call in concurrently, so queue
  // them here rather than relying on pg's internal queue (deprecated when a
  // query is issued while another is running).
  let chain = Promise.resolve();
  const db = {
    query(text, params) {
      const run = chain.then(() => raw.query(text, params));
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    end() {
      return raw.end();
    },
  };

  // Take the lock before touching the run row, so a second process cannot
  // mark this run as failed.
  const lock = await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [LOCK_KEY]);
  if (!lock.rows[0].ok) {
    await db.end();
    throw new Error('another ebay-image-copy process is running');
  }

  process.on('SIGTERM', () => {
    stopping = true;
    log('stop-requested', { signal: 'SIGTERM' });
  });
  process.on('SIGINT', () => {
    stopping = true;
    log('stop-requested', { signal: 'SIGINT' });
  });

  const session = {
    listings: 0,
    done: 0,
    failed: 0,
    terminal: 0,
    outOfScope: 0,
    interrupted: 0,
    skipped: 0,
    ownSkipped: 0,
    bytes: 0,
    images: 0,
  };
  const t0 = Date.now();
  const ctx = { db, runId, session, concurrency, t0, sink: null };
  ctx.sink = makeSink(db, runId, session);
  let scanStatus = 'not-started';
  let tailStatus = 'not-started';
  let retryStatus = 'not-started';
  try {
    // --store-names limits the scan to listings of those stores (exact store_name
    // match). Every name must match exactly one store, or the run refuses to start.
    let storeIds = null;
    if (storeNames) {
      const found = await db.query('SELECT id, store_name FROM stores WHERE store_name = ANY($1::text[])', [storeNames]);
      if (found.rows.length !== storeNames.length) {
        throw new Error(
          `--store-names matched ${found.rows.length} of ${storeNames.length} stores (found: ${found.rows.map((r) => r.store_name).join(', ') || 'none'})`,
        );
      }
      storeIds = found.rows.map((r) => r.id);
    }
    const started = await db.query(
      `INSERT INTO ebay_image_copy_runs (run_id, status) VALUES ($1, 'running')
       ON CONFLICT (run_id) DO UPDATE SET status = 'running', updated_at = now()
       RETURNING cursor_listing_id`,
      [runId],
    );
    if (ingestDir) {
      const summary = await ingestPhase(ctx, ingestDir, putConcurrency);
      await db.query(`UPDATE ebay_image_copy_runs SET status = 'paused', updated_at = now() WHERE run_id = $1`, [runId]);
      log('finished', { runId, mode: 'ingest', dir: ingestDir, ...summary, ...session, gbWritten: +(session.bytes / 1e9).toFixed(3), elapsedSec: Math.round((Date.now() - t0) / 1000) });
      if (stopping) process.exitCode = 130;
      return;
    }
    const resumeAfter = retryOnly ? null : started.rows[0].cursor_listing_id;
    const nowRow = await db.query('SELECT now() AS ts');
    const runStarted = nowRow.rows[0].ts;
    log('start', {
      runId,
      retryOnly,
      statuses,
      storeNames,
      limitListings: Number.isFinite(limitListings) ? limitListings : null,
      concurrency,
      maxRps,
      batchListings,
      resumeAfter,
      bucket: BUCKET,
      prefix: PREFIX,
      region: REGION,
    });

    if (!retryOnly) {
      scanStatus = await scanPhase(ctx, {
        db, runId, session, statuses, batchListings, limitListings, cursor: resumeAfter, phase: 'scan', storeIds,
      });
      if (!stopping && scanStatus === 'exhausted') {
        tailStatus = await scanPhase(ctx, {
          db, runId, session, statuses, batchListings, limitListings: Infinity, since: runStarted, phase: 'tail', storeIds,
        });
      }
    }

    if (!stopping && (retryOnly || (scanStatus === 'exhausted' && tailStatus === 'exhausted'))) {
      retryStatus = await retryPhase(ctx);
    }

    const complete = retryOnly
      ? !stopping && retryStatus === 'done'
      : !stopping && scanStatus === 'exhausted' && tailStatus === 'exhausted' && retryStatus === 'done';
    const finalStatus = stopping ? 'stopped' : scanStatus === 'limit' ? 'paused' : complete ? 'complete' : 'paused';
    await db.query(`UPDATE ebay_image_copy_runs SET status = $2, updated_at = now() WHERE run_id = $1`, [runId, finalStatus]);
    log('finished', {
      runId,
      status: finalStatus,
      scan: scanStatus,
      tail: tailStatus,
      retry: retryStatus,
      ...session,
      gbWritten: +(session.bytes / 1e9).toFixed(3),
      elapsedSec: Math.round((Date.now() - t0) / 1000),
    });
  } catch (e) {
    try {
      await db.query(`UPDATE ebay_image_copy_runs SET status = 'error', updated_at = now() WHERE run_id = $1`, [runId]);
    } catch {
      // the connection may already be gone
    }
    throw e;
  } finally {
    try {
      await db.end();
    } catch {
      // ignore
    }
  }
}

main().catch((e) => {
  log('error', { message: short(e) });
  process.exitCode = 1;
});
