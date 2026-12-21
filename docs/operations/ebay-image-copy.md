# eBay listing photo copy

Built 2026-12-20 on branch `feat/ebay-image-copy` (not merged). Job: `backend/scripts/ebay-image-copy/copy-ebay-images.cjs`. Tables: migration `1792300000000-CreateEbayImageCopy.ts`.

## What it does

Copies the photos of eBay listings Omni holds in `ebay_published_listings` into the app's S3 bucket, as the same WebP variants the app produces (`backend/src/storage/image-processor.service.ts`):

| Object | Size | Quality |
|---|---|---|
| `<prefix>catalog-images/ebay-copy/<digest>.webp` | max 2048 px (canonical) | q85 |
| `<prefix>catalog-images/ebay-copy/<digest>_thumb.webp` | 200×200 cover | q75 |
| `<prefix>catalog-images/ebay-copy/<digest>_sm.webp` | 320 inside | q78 |
| `<prefix>catalog-images/ebay-copy/<digest>_medium.webp` | 800 inside | q80 |
| `<prefix>catalog-images/ebay-copy/<digest>_lg.webp` | 1200 inside | q82 |

- `<digest>` is the first 20 hex characters of `sha256(source URL)`. A picture used by several listings is downloaded and stored once.
- `<prefix>` is `AWS_S3_PREFIX` (`mhn/` in production). The job refuses to run without a prefix unless `ALLOW_ROOT_PREFIX=1`.
- Dominant colour is computed on the image flattened onto white, so transparent cut-outs are not averaged as black.
- `width`/`height` are the stored image's size after EXIF rotation.

**Scope.** Listings with `listing_status` `active` or `out_of_stock` and a non-empty `image_urls`: 1,120,651 listings, 11,613,506 URL slots, **4,780,996 distinct URLs** (4,699,264 on `i.ebayimg.com`). Only `ebay.com` image hosts are fetched (`ebayimg.com` and `ebaystatic.com`). Other external hosts are recorded as `out_of_scope` and not copied (on the 2026-12-20 sample about 5% of URLs, mostly a supplier CDN). Our own bucket and `app.omnicoreholding.com` URLs are skipped.

To find a listing's copy: take each `image_urls` entry, compute the digest, and look it up in `ebay_image_copies` by `source_digest`.

## Tables

- `ebay_image_copies`: one row per source URL. `status` is `done`, `failed` (retried until 5 attempts are used), `gone` (HTTP 404/410), `too_large` (over 25 MB), `decode_failed`, `out_of_scope`, or `in_progress` (being fetched, or interrupted by a crash). Terminal statuses (`done`, `gone`, `too_large`, `decode_failed`, `out_of_scope`) are never fetched again or downgraded.
- `ebay_image_copy_runs`: one row per run (`run_id`). It holds the listing cursor, counters and status (`running`, `paused`, `stopped`, `complete`, `error`).

Nothing else is written. `ebay_published_listings` is read-only for this job.

## Phases

1. **scan**: walks listings by id from the run's cursor. URLs with no row yet are fetched.
2. **tail**: walks listings updated since the run started. This catches listings that were inserted behind the scan cursor.
3. **retry**: revisits `failed` and `in_progress` rows with attempts below 5.

A run is `complete` only when all three phases finish. A `--limit-listings` pilot stops after the scan and is `paused`.

## Where it runs

In its own container, from the backend image, with its own memory and CPU limits. The backend container has a 1.76 GB limit shared with the live app; the host has 2 vCPUs.

Server layout: `/home/ubuntu/copyjob/copy-ebay-images.cjs` and `copyjob.env` (`chmod 600`). `copyjob.env` holds `DB_HOST=postgres` (direct to Postgres, **not** pgbouncer), `DB_PORT=5432`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `AWS_S3_BUCKET`, `AWS_S3_REGION`, `AWS_S3_PREFIX=mhn/`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`. The values come from the backend container's environment. Never paste them into chat or commit them.

Start a run detached:

```powershell
sudo docker run -d --name ebay-image-copy-<run-id> \
  --network realtrackapp_default \
  --memory 768m --cpus 1 --stop-timeout 180 \
  --env-file /home/ubuntu/copyjob/copyjob.env \
  -e NODE_PATH=/app/node_modules -e UV_THREADPOOL_SIZE=4 \
  -v /home/ubuntu/copyjob:/job:ro \
  --entrypoint node realtrackapp-backend:p3s4-ce652323-20261220 \
  /job/copy-ebay-images.cjs --run-id <run-id> [--limit-listings <n>] [--concurrency 4] [--max-rps 8]
```

- `--concurrency` is capped at 4 (the container budget). `--max-rps` defaults to 8 requests per second to eBay's image host.
- Retry-only pass: add `--retry-only`.
- Limit a run to some stores: `--store-names "Artistic Haul,Primewardrobeusa,The Fashion Story"` (exact `stores.store_name` values, comma-separated). The run refuses to start unless every name matches exactly one store. Without the flag the run covers every eBay store.
- Changing CPUs on a running container does not need a restart: `sudo docker update --cpus 2 ebay-image-copy-<run-id>`. The full run was switched from 1 to 2 CPUs on 2026-12-20 at about 13:23 UTC (see Results). Check the limit with `sudo docker inspect ebay-image-copy-<run-id> --format '{{.HostConfig.NanoCpus}}'` (`2000000000` = 2 CPUs).
- Stop: `sudo docker stop -t 180 ebay-image-copy-<run-id>`. The job stops taking new URLs at once. Work already started finishes within the timeouts (fetch 30 s × 3 attempts, plus back-offs; S3 PUT 60 s). A URL stopped before its fetch starts is returned to `failed` with its attempt refunded.
- Resume: start the same `--run-id` again. It continues from the stored cursor. A second process for the same run cannot start while one is running (global advisory lock).

## Checking progress

```sql
SELECT run_id, status, listings_done, images_done, images_failed, cursor_listing_id, updated_at
FROM ebay_image_copy_runs ORDER BY started_at;

SELECT status, COUNT(*) FROM ebay_image_copies GROUP BY 1 ORDER BY 2 DESC;
```

```powershell
sudo docker logs --tail 3 ebay-image-copy-<run-id>
```

## Rules

- Do not change `ebay_published_listings` from this job. Its UPDATE trigger bumps the listing revision.
- Do not point the job at pgbouncer. Read-only startup options through pgbouncer poison pooled connections (project memory).
- Keep the job to one container at a time. The advisory lock enforces this, but do not start a second run by hand.
- Reading the image host is the job's only external traffic. It sends the User-Agent `image-fetch/1.0`.
- Each source image costs five S3 objects; PUT requests are billed per object.

## Results

- **Smoke (2026-12-20, run `smoke`, 20 listings):** 212 images done, 0 failed, 87 s. Checked in S3: all five variants present; stored dimensions match the canonical file.
- **Pilot (run `pilot`, 1,000 listings, 2026-12-20 08:18–09:10 UTC):** 9,066 images done, 0 failed, 333 out of scope (all `images.gridxconnect.io`), 408 own-host skipped, 554 already copied. 1.18 GB written, about 130 KB per image across all variants. 2.9 images/s on one CPU; the container ran at about 100% CPU, so the job is CPU-bound, not limited by eBay.
- **Full run (run `full`, started 2026-12-20 09:15 UTC, container `ebay-image-copy-full`):** 4.78M distinct URLs in scope. At 2.9 images/s on one CPU, about 19 days. Expected output about 600 GB and about 23M S3 PUT requests. The run ends with a retry pass; check `ebay_image_copy_runs` for `complete`.
- **CPU change (2026-12-20, about 13:23 UTC, owner approved):** `ebay-image-copy-full` raised from 1 to 2 CPUs with `docker update`; no restart. Container CPU went from about 100% to about 190–200%. Image rate went from about 3.0/s (1 CPU) to about 4.6–5.0/s (2 CPUs, measured over 13:25–14:04 UTC), roughly 1.5× faster, not 2×. The job is not purely CPU-bound once it has two cores.
- **Progress at 14:04 UTC:** run `full` 7,100 listings scanned, 56,265 images done, 0 failed. All runs in `ebay_image_copies`: 65,543 done, 15 in progress, 725 out of scope. Remaining is about 4.7M distinct URLs, so at 4.6–5.0/s the estimate is about 11–12 days (down from about 19 at 1 CPU). This is an estimate, not a measured finish time.
- **Scope cut to the three fashion stores (2026-12-20, about 14:29 UTC):** the user wants canonical images only for Artistic Haul, Primewardrobeusa and The Fashion Story. The full all-store run was stopped cleanly at 14:29 UTC (`stopped`, 7,800 listings scanned, 63,050 images done, 0 failed; resumable from its cursor). Run `fashion3` started with `--store-names` on 2 CPUs. Scope: AH 52,563 listings with images / 154,445 distinct URLs; Primewardrobeusa 8,986 / 74,056; The Fashion Story 9,327 / 76,202; about 282,579 distinct URLs across the three, 4,541 already copied, so about 278,500 to fetch. Prime Wardrobe De (`Prime Wardrobe De`, 4,756 listings) is not included. At about 5 images/s that is about 15–16 hours.
- **Local chunked pipeline (2026-12-20, from about 15:07 UTC; superseded on 2026-12-21 by run-chunks.v2.sh, see the local pipeline v2 section below):** the server fetch was slow (about 3 images/s on 2 CPUs), so the remaining fashion copy now runs from this PC. `local/fetch-encode.cjs` fetches eBay images with 16 workers and 10 requests/s, encodes the five WebP files with sharp (same spec as the server job), and writes them with `manifest.tsv` into a chunk folder. `local/run-chunks.sh` does the chunks in order: encode 10,000 URLs, stream the folder to the server inbox over SSH, run the server job with `--ingest` (run id `local-fashion`), then delete the server inbox folder and the local folder. A chunk that fails stops the loop and keeps its files; re-running resumes. The URL list is `C:\copy-work\remaining.txt` (272,774 URLs, from the three stores minus rows already done), split into `C:\copy-work\chunks\c0000.txt` to `c0027.txt`; the driver writes `C:\copy-work\state\<chunk>.done`.
- **Measured on the first chunk (c0000):** 9,999 done, 0 failed, 1 out of scope; encode about 8.3 images/s (20 min per 10,000), transfer 2.2 GB in about 7 min, ingest about 2 min. About 265 KB per image across the five files, so the full set is about 72 GB.
- **Ingest mode (`copy-ebay-images.cjs --ingest <folder>`):** reads `manifest.tsv`, uploads the five files of each `done` row to S3 (12 uploads at a time), and writes the rows with the same rules as the scan. Re-running a folder rewrites the same keys.
- **Lower WebP encode effort (not applied):** cheaper, but it changes the bytes the app would otherwise produce.

## Local pipeline v2 (2026-12-21)

Status (updated 2026-12-22): the v1 files are deleted. run-chunks.sh (renamed run-chunks.v1-retired.sh.txt at the switch to v2) and fetch-encode.cjs were removed from backend/scripts/ebay-image-copy/local after the last chunk finished (2026-12-21 16:19 UTC). Nothing in the v2 files loads them. run-chunks.sh is superseded by run-chunks.v2.sh. Do not restore or start run-chunks.sh. The guard text below still names them; it only checks for running processes. See "Current state" at the end. It has no lock, it marks a chunk done after a weak check, it does not retry, and it overwrites each step log. The chunks finished under it (c0000 to c0004) are not touched by this change.

Files, all in backend/scripts/ebay-image-copy/local:

- fetch-encode.v2.cjs: the encoder. Its transform() and variant table are byte-identical to fetch-encode.cjs. It adds process handlers, a 30 s heartbeat, a per-request timeout and a stall timeout, atomic WebP and manifest writes, startup repair, an atomic lock directory (encoder.lock.d) and documented exit codes. Round 3 adds a parent-process check, the out/encoder.stop file, and a free-space stop (see Round 3 below).
- run-chunks.v2.sh: the driver. Retries, verification before and after the server ingest, an atomic lock directory (driver.lock.d) with driver.pid for the supervisor, and the done marker written last. Round 2 (2026-12-21) adds the old-driver check, hard timeouts on ship and ingest, and step-specific exit codes. Round 3 adds the free-space precheck, driver.stop, and the server-side ship count gate.
- supervise-chunks.ps1: keeps the driver running, restarts it, detects hangs, gives up after -MaxRestarts starts without progress (default 8), and keeps the machine awake. -Stop and -CheckLegacy are described below.

### Start

Historical (2026-12-22): the steps below were used for the run on C:/copy-work. That run finished on 2026-12-21 and the folder was deleted, so a new run needs a new work folder, and the -Work path below must change. Only the v2 files are still in the folder.

Check first that run-chunks.sh has exited for C:/copy-work. The supervisor refuses to start while an old driver (run-chunks.sh) or an old encoder (fetch-encode.cjs) works on the same work folder. The guard is scoped to the work folder (decision, fix round 1): a test folder such as C:/copy-work/testv2/... is not blocked by the live run. A real start on C:/copy-work refuses with exit 3 until the live run has stopped. Then:

    powershell -NoProfile -ExecutionPolicy Bypass -File F:/apps/rt-ebay-image-copy/backend/scripts/ebay-image-copy/local/supervise-chunks.ps1 -Work C:/copy-work -MaxRps 10 -FetchConcurrency 16

To keep it running after the window closes, start it hidden:

    Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','F:/apps/rt-ebay-image-copy/backend/scripts/ebay-image-copy/local/supervise-chunks.ps1','-Work','C:/copy-work'

The supervisor refuses to start while another supervisor is running. A v2 driver that is still running from an earlier supervisor (it holds driver.pid) is adopted and monitored, not started a second time.

Every pid check reads the command line, so a pid reused by an unrelated process is not trusted. Before each driver start the supervisor removes driver.pid when it does not name a live v2 driver for this work folder, and it removes out/cNNNN/encoder.lock.d (and the old encoder.lock file) when its pid is not a running encoder. Each removal is logged in logs/supervisor.log. The supervisor accepts C:/copy-work, C:\copy-work and /c/copy-work, and writes all paths in the drive-letter form (C:/copy-work). A missing chunks folder is an error (exit 2), not "nothing to do". The driver also puts /usr/bin and /bin on its own PATH, so a hidden start from a bare PATH still runs the coreutils.

The driver itself refuses to start beside an old driver or encoder on the same work folder (exit 75). It calls the supervisor's check, so both use one rule:

    powershell -NoProfile -ExecutionPolicy Bypass -File F:/apps/rt-ebay-image-copy/backend/scripts/ebay-image-copy/local/supervise-chunks.ps1 -Work C:/copy-work -CheckLegacy

That prints each old process found (OLD pid: command line) and exits 0 when none, 3 when some. It starts nothing and writes nothing.

### Status

    powershell -NoProfile -ExecutionPolicy Bypass -File F:/apps/rt-ebay-image-copy/backend/scripts/ebay-image-copy/local/supervise-chunks.ps1 -Work C:/copy-work -Status

This prints chunks done, the driver pid, the last lines of driver.log and supervisor.log, and a warning if run-chunks.sh is still running. It starts nothing. Plain tail of C:/copy-work/driver.log works too.

### Stop

Add -Stop to the same command. The supervisor stops first, so it cannot start the driver again. It is asked through the stop file logs/supervisor.stop, so its finally block runs: supervisor.log then shows the keep-awake release. Only if it has not exited after 45 s is it killed (Stop-Process -Force, logged).

Then the v2 driver for this work folder is asked to stop through **driver.stop** (round 3). The driver finishes its current step: an encode stops its encoder cleanly (the encoder drains its in-flight URLs and keeps its finished rows), and a ship or an ingest finishes its current ssh call. The driver then exits 0 and removes driver.stop. -Stop waits up to **300 s** for that. (Corrected in round 4: the earlier wording said a ship or an ingest always runs to its end. A ship or ingest still running after 300 s is ended with the driver tree, and the next run ships or ingests that chunk again.) Only if the driver is still running after that is its process tree killed (taskkill /T /F), and only the pid recorded in logs/supervisor-state.json (or driver.pid when the state file is missing), and only while its command line is run-chunks.v2.sh for this work folder. Every step is logged in supervisor.log.

Creating driver.stop by hand has the same effect on a running driver. A supervisor run that starts removes a leftover driver.stop. If a driver exits 0 before all chunks are done, the supervisor stops too (it does not restart the driver into the stop).

Tested (round 3, a live supervisor and driver on a test folder): -Stop stopped the supervisor first, the driver drained its encoder and exited 0 within about 30 s, and -Stop reported it gone. A resume after this stop was not run in round 3.

### Resume

Start the supervisor again. A chunk with state/cNNNN.done is skipped. A partly encoded chunk resumes from out/cNNNN/manifest.tsv. A chunk that was shipped but not ingested is shipped again, and the server folder is replaced. The ingest rewrites the same S3 keys, so running it twice is safe.

### What a retry looks like

driver.log shows each attempt and each wait, for example:

    [2026-12-21T05:20:40Z] c0007: encode attempt 1 failed (encoder exit 3)
    [2026-12-21T05:20:40Z] c0007: waiting 30s before the next attempt
    [2026-12-21T05:20:40Z] c0007: encode attempt 2 of 5 (max-rps 10, fetch-concurrency 16)

Waits are 30 s, 60 s, 120 s and 240 s (the cap is 900 s). Each step has five attempts. After the fifth failure the driver exits with the code for that step and keeps the folders, and it writes state/cNNNN.status with the step it stopped in. The supervisor then starts the driver again, waiting 30 s, then 60 s, and so on up to 10 minutes between starts. After -MaxRestarts starts (default 8) without a new chunk done, the supervisor gives up with exit 4 and says so in supervisor.log. Fix the cause, then run the supervisor again. Read driver.log and logs/ingest-cNNNN.log to see the cause.

Driver exit codes: 0 all chunks done, or driver.stop honoured; 1 a chunk file is unreadable or has no URLs; 2 usage error (rps must be 1 to 50, fetch-concurrency 1 to 64), a work dir that is not an absolute drive path, or EBAY_COPY_MIN_FREE_GB or EBAY_COPY_ORPHAN_POLL_S not a whole number; 3 encode failed all attempts (round 4: the encoder's last fatal or exit line is copied into driver.log); 4 ship failed all attempts; 5 ingest failed all attempts; 6 the encoder still has failed rows after all attempts (nothing is shipped; the local folder is kept); 7 the encoder stopped for a network outage on its last attempt; 8 free space (see below); 9 the server could not be read for a free-space check over ssh (round 4; nothing was started); 75 another driver holds driver.lock.d, an old driver or encoder works on this work folder, or an encoder holds encoder.lock.d.

The retry waits are interruptible: a driver.stop ends a wait early, and the driver stops before its next attempt.

### What is verified

- Chunk input: the driver counts the chunk's distinct non-empty URL lines. A chunk with none is not copied (exit 1). An unreadable chunk makes the encoder exit 2 with a fatal event, never an empty run.
- Encode: the encoder exit code is 0, its finished event says stopped false, the manifest has the header and no malformed row, its rows equal the distinct URLs less the own-host URLs the encoder skips (skipped_own), no row is failed, no temp files are left, and the WebP count equals five times the done rows. A failed row sends the encoder round again (it fetches failed rows again). If failed rows are still there after five attempts, the driver stops with exit 6 and keeps the folder.
- Ship: tar excludes manifest.tsv.bak-* and manifest.tsv.tmp-* (and encoder.lock.d and encoder.stop). The server counts the WebP files and renames the .partial folder into place only when the count equals 5 x done rows (round 3: the check is on the server, before the rename; a mismatch exits 9 and nothing is promoted). The driver requires SHIPPED and PROMOTED and tar exit 0. A failed ship removes the server's .partial folder. The ship is killed after EBAY_COPY_SHIP_TIMEOUT_S (default 3600 s).
- Ingest: the finished event says stopped false, rows equals the manifest rows, uploaded equals the done rows, and failed is 0. Any failed row at the server fails the attempt. The ingest is killed after EBAY_COPY_INGEST_TIMEOUT_S (default 7200 s). After any failed ingest attempt, the driver looks on the server for the chunk's container (docker ps -aq filtered by name) and removes it (docker rm -f) before the next attempt. It does not assume the ssh session's end stopped the container. The ingest logs only start and finished events, so the timeout is the hang check for it.
- Server provenance: at each chunk start the driver logs the first 12 characters of the sha256 of copy-ebay-images.cjs on the server and of the ingest image id. Read-only, and a failure there does not stop the chunk.
- Only after the ingest check is state/cNNNN.done written. Only after that is the server inbox folder deleted, and then the local out folder.

### Heartbeats, hang detection and keep-awake

- The encoder writes a heartbeat event every 30 s with processed, of, perSec, counts, rssMB and sinceProgressSec. sinceProgressSec is informational only (round 3).
- While a step runs, the driver writes a line to driver.log every 5 minutes. For the encoder, the stall test is the wall-clock age of the encoder log file (its last write, from its mtime; round 3). When the age reaches EBAY_COPY_STALL_S (default 600 s), the driver writes one STALLED line per encode attempt and then stays quiet. The encoder writes a heartbeat every 30 s even while paused, so a growing age means the encoder has stopped writing. A deliberate pause (an eBay throttle or the network breaker, reported as paused in the last heartbeat, searched over the whole file) is logged as still running and is not treated as a stall.
- The driver's heartbeat subshell ticks every 5 s. Each tick it checks the driver (it exits when the driver is gone) and driver.stop (it creates out/cNNNN/encoder.stop once). Its sleep child is recorded in logs/heartbeat-sleep-<pid>.pid and removed with the subshell at exit.
- The heartbeat subshell exits when the driver is gone, and it stops its own sleep child, so no sleep process is left behind (checked in round 2).
- The supervisor checks driver.log every 30 s. If it has not changed for 20 minutes, the driver's process tree is killed and the driver is started again. The encoder resumes from its manifest.
- While the supervisor runs, it requests ES_CONTINUOUS plus ES_SYSTEM_REQUIRED, so the PC does not go to system sleep. It clears the request when it exits. The request covers system sleep only, not the screen, and a reboot clears it. After any restart, check status.
- supervisor.log records each call and its return value. Seen in testing: 0x80000000 when the request is set and 0x80000001 when it is released. A return value of 0 is logged as a failure, as the API documents.
- The request itself is not yet confirmed. To confirm it, run powercfg /requests from an elevated PowerShell while the supervisor runs. The supervisor's powershell.exe should be listed under SYSTEM. This check was not run, because no elevated shell was available.
- A -Stop releases the request through the supervisor's finally block, and the release line is logged (round 2 check). A kill of the supervisor process still releases the request when the process exits, but no release line is written in that case.
- The supervisor's loop catches an error in one pass, logs it as supervisor error, and carries on (a locked supervisor.log no longer ends supervision).

### Files and logs

- driver.log: timestamped driver lines (the supervisor's own lines are in logs/supervisor.log).
- logs/encode-cNNNN.log, logs/ship-cNNNN.log, logs/ingest-cNNNN.log: step output, appended, one block per attempt.
- logs/supervisor-driver.out and .err: raw driver output, overwritten at each driver start.
- logs/supervisor-state.json: the pids of the supervisor and its driver.
- logs/supervisor.log: every supervisor decision. It includes each start and restart, each removed driver.pid or stale encoder.lock (with the pid it named), whether a stop closed the driver or had to force it, and the keep-awake return values.
- driver.pid: pid of the running driver, written by the driver while it holds driver.lock.d, removed when it exits.
- driver.lock.d: the driver's atomic lock (a folder with pid and start files). A stale one (its pid is not a running v2 driver) is removed only when those two values are unchanged since they were read (round 3).
- driver.stop: asks a running driver to stop (see Stop). Removed by the driver when it honours it, and by -Stop and by a new supervisor run.
- out/cNNNN/encoder.lock.d: exists only while an encoder runs on that folder (round 3; the old file encoder.lock is no longer created by v2).
- out/cNNNN/encoder.stop: written by the driver while driver.stop is present, so the encoder drains. Removed by the driver after each encode attempt.
- out/cNNNN/inflight/ (round 4): one marker per URL whose transform is running, holding the URL. A marker left after the encoder exits is one crash for that URL (<digest>.crashes counts them). Markers are removed when the transform ends; the ship leaves this folder out.
- state/cNNNN.shipped (round 4): written after a verified ship, holding the expected WebP count. A later run that finds the server folder with that count skips the ship. Removed when the chunk is marked done.

### Encoder exit codes

0 finished. 130 stopped: a signal, the out/encoder.stop file, or the parent process gone (the encoder checks its parent every 30 s; --parent-pid defaults to its parent). 2 uncaught error, the input file cannot be read, or manifest.tsv exists but cannot be read (round 3: no longer treated as an empty manifest). 3 fatal disk error (ENOSPC, EMFILE, or EPERM, EBUSY or EACCES that does not clear after retries). 4 another encoder holds encoder.lock.d (a holder whose pid is not a running fetch-encode process is not counted; its lock is removed). 5 more than half of the URLs failed in this run. 7 stopped by the network breaker: --net-breaker consecutive network errors (default 60) across all workers. Every 10 in a row pauses all workers for 60 s times the streak count, capped at 10 minutes. 8 free space: the out drive has less than 2 GB (checked on each heartbeat, and drains the run cleanly; the rows already done stay valid). The driver retries every exit code except 4, 8 and a driver.stop stop; code 4 stops that chunk with exit 75.
Round 4 adds two encoder exit codes, both retried by the driver like other failures: **9** stopped because a block was suspected (a storm of 401, 403, 407, 451 or HTML responses; see Round 4), and **10** stopped because the run-wide pause budget (2 h of throttle and breaker pauses) was used up.

Transforms run in worker threads, so a transform that does not finish within --transform-timeout-ms (default 60000) is abandoned: its worker is terminated and the URL gets a **failed** row (retryable; round 3, MUST 10) with the error "transform did not finish in 60000 ms". The next encode attempt fetches it again. Only a real decode failure is decode_failed.

### Known limits

- A native libvips call that never returns is abandoned after --transform-timeout-ms: its worker thread is terminated, but a native call that is stuck may keep its memory until the encoder exits. The supervisor restarts the driver after 20 minutes of silence in driver.log.
- A crash or kill repeats up to 99 rows of work (about 30 s of work at most): the manifest is rewritten every 100 new rows and on each heartbeat, and a resumed run repairs it. Accepted, not changed.
- The ssh host key is trusted on first use (StrictHostKeyChecking=accept-new). EBAY_COPY_STRICT_HOSTKEY=1 requires the key to be in ~/.ssh/known_hosts already. Not switched on by default, so the live run is not affected.
- Ship and ingest have hard timeouts (see What is verified). The SSH keepalive (30 s, six misses) still ends a dead connection sooner. A timed-out ingest's server container is stopped by the driver. If that stop fails, the next attempt waits while the container runs, and the supervisor's restart ceiling eventually stops the run.
- A URL whose fetch used up its attempts is a failed row. The driver fetches it again on the next encode attempt, up to five. If it still fails, the chunk stops with exit 6 and the folder is kept. Nothing is marked done with failed rows, and nothing is skipped silently. A URL that never succeeds (for example a bad host in the list) needs a decision by a person: fix or remove it in the chunk, or accept it as failed and move on by hand.
- The server's run counter ebay_image_copy_runs.images_done is added to again when a chunk is ingested a second time. The S3 objects and per-URL rows are correct; the run totals can be too high after a retry (review finding F-06, not changed here).
- Each WebP is fsynced before its rename, and transform work is limited to two slots per encoder thread. Both cost throughput. Neither has been measured on this PC.
- The hang check reads driver.log only. It sees progress in a step only through the heartbeat lines.
- A reused pid in driver.pid or encoder.lock is judged by its command line (round 2), so a pid that is not a v2 driver or a fetch-encode process no longer blocks a start. The supervisor also clears both before each start, as before.
- A driver that exits 75 because another driver holds driver.pid, or because an encoder holds encoder.lock, is restarted by the supervisor at the backoff pace. The lock holder may be real, so this is intended. The restart ceiling (-MaxRestarts) still stops the supervisor with exit 4 if nothing changes.
- Logs are not rotated.
- **Server run counter double count (M-9, round 3: not changed).** The server's ebay_image_copy_runs.images_done is added to again when a chunk is ingested a second time. Fixing it needs a change to copy-ebay-images.cjs and a server redeploy, which is out of scope for the v2 files. The S3 objects and per-URL rows are correct.
- **A 200 response that is not an image is terminal (round 3).** It is recorded as decode_failed and not retried. A transient eBay error page served with HTTP 200 would therefore be lost to this run. To retry such a URL, remove its row from out/cNNNN/manifest.tsv and its five WebP files before the chunk's encode (not done automatically). The same applies to 400, 401, 403 without Retry-After, and 451, which are recorded as gone.
- **A stalled encode is judged by the log age (round 3).** An encoder that still writes heartbeats but finishes no URL is not flagged as STALLED. Each URL has its own request, stall and transform timeouts, so a single stuck URL cannot hang the run. A whole-process hang shows as a growing log age.
- **Free space has two thresholds.** The driver needs EBAY_COPY_MIN_FREE_GB (default 12) before each encode (local drive and server root) and each ship (server root; the local drive too only when EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP=1, see Round 5). The encoder stops below 2 GB on the out drive (exit 8). The driver's threshold is what starts a step; the encoder's is the hard stop during one.
- **Parent-process check on Windows.** The encoder's parent check uses the driver's Windows pid (--parent-pid). It was tested with a pid that is not running (the encoder drained and exited 130 on the first 30 s tick) and with the driver alive. Tested on 2026-12-21 with a real driver (see the test run below): a graceful stop (SIGTERM to the driver) stops its encoder at once; a hard kill (taskkill /F of the driver) left the encoder running for about 30 s in the first pass (see the next bullets; since the second pass the driver stops it within about 5 s).
- **A hard-killed driver: its encoder is stopped within about 5 s (fixed 2026-12-21, second pass).** Before the fix, the encoder ran on after taskkill /F of the driver until its own 30 s parent check and then drained (test T6, first pass: FAIL). Now the driver's heartbeat subshell, which ticks every 5 s, sees the driver gone, stops the encoder with taskkill /T /F and exits. Measured in T6 (second pass): encoder gone 5 s after the kill; heartbeat subshell and its sleep child gone 6 s after it. The encoder's own 30 s parent check (MUST 9) is still there as the fallback. Rows already flushed to manifest.tsv are kept; rows after the last flush (every 100 rows or the 30 s heartbeat) are encoded again. A graceful stop (the driver's TERM trap, or -Stop) still drains the encoder.
- **A rerun in the first seconds after a hard kill can exit 75.** While the encoder is being stopped (about 5 s), a new driver run may find out/cNNNN/encoder.lock.d held and exit 75 ("encoder.lock.d is held by another encoder"). Wait about 10 s after a hard kill before a manual rerun. The supervisor retries at its backoff pace.

### Testing (2026-12-21)

Round 1 (2026-12-21), no real SSH, no live folder writes, encoder reads real eBay CDN URLs at low rate: node --check on fetch-encode.v2.cjs; bash -n on run-chunks.v2.sh; the PowerShell parser on supervise-chunks.ps1. Encoder parity with fetch-encode.cjs, kill and resume, driver retries with the stub SSH, a safe failure, the driver lock and a kill and rerun passed in the earlier round (folders under C:/copy-work/testv2).

Fix round 1 checks, in C:/copy-work/testv2/fix1/work with the stub SSH and the real encoder and stub server:

- Full supervised run with a reused pid planted in driver.pid and out/c0000/encoder.lock. Both were removed and logged, two 20-URL chunks were verified and marked done, exit 0.
- Stop in the middle of an encode. The driver was killed after the 20 s close wait, driver.pid and the encoder lock were cleared, and no process was left.
- Resume after that stop. The finished chunk was skipped, the interrupted one finished, exit 0.
- Against the live C:/copy-work while the old run is still going: -Status exit 0 and warns about the old run; -DryRun exits 3 with a refusal; the live logs were not changed.

Not done: a real chunk run through the supervisor, the powercfg check, and the ship and ingest paths against the real server. The live old run on C:/copy-work has to stop at a chunk boundary first.

Round 2 (2026-12-21), fix of the review findings H-01 to H-04, M-01 to M-07, L-01 to L-06 and QA-01 to QA-04 (M-08 is in copy-ebay-images.cjs, not a v2 file, and is not changed). Stub SSH and a stub image server on 127.0.0.1 only: no eBay requests, no server or S3 writes, no writes under the live C:/copy-work (its only use was a read-only -CheckLegacy and a DRY run). Folders under C:/copy-work/fix2qa. Checks passed:

- node --check, bash -n and the PowerShell parser; the transform, rotatedDims and VARIANTS text is identical to fetch-encode.cjs.
- Encoder parity: 12 images (including EXIF orientations 3, 6 and 8, PNG with alpha, WebP, and an image larger than the lg variant) gave 60 WebP files byte-identical to fetch-encode.cjs, and the same manifest content.
- Transform timeout (1 ms): every row decode_failed with the timeout error, no hang, exit 0.
- Failed rows (500 always, non-image) and a 500 that clears on retry: failed rows recorded, the retried URL done.
- Network breaker (--net-breaker 4 against a closed port): exit 7, stop reason network-outage.
- Unreadable input: exit 2 with a fatal event, not an empty run.
- Encoder lock held by a pid that is not an encoder: removed and logged.
- Driver end to end: chunk c0000 done with 14 rows, 12 done, ingest verified with failed 0; chunk c0001 with a permanently failing URL stopped with exit 6, folder kept, state/c0001.status says encode stopped (exit 6).
- Ingest hang (sleep past a 6 s limit): killed each time, server container stop called, five attempts, exit 5.
- Old-encoder guard: a dummy process named as an old encoder on the work folder makes the driver exit 75 and -CheckLegacy exit 3. Read-only against the live folder: -CheckLegacy reported the old driver still running, and a DRY run said a real start would refuse.
- Supervisor end to end: two chunks done, exit 0, keep-awake set and released (0x80000000 then 0x80000001), supervisor log shows the release.
- Supervisor give-up: with a dead SSH target and -MaxRestarts 2 it stopped after two starts with exit 4 and released keep-awake.
- Supervisor -Stop: the stop file made the supervisor exit normally, with the release line logged; the driver was then stopped.
- Driver TERM during ship and during an encode: the encoder process stopped, the driver exited 130, driver.pid was removed.
- Heartbeat subshells: no sleep process left after the runs.
- Dry runs (driver and -DryRun) wrote nothing. Bad arguments (rps 100, fetch-concurrency 0) exit 2. A backslash work path is normalised.

Not tested: a real eBay throttle pause (the paused heartbeat path is code-reviewed only), a ship timeout (same code path as the ingest timeout), the server ingest against the real server, the powercfg check. Harness note: when a test starts the supervisor from Git Bash, set the SSH environment variable inside PowerShell. Git Bash rewrites POSIX paths in variables passed to powershell.exe, which broke the first supervised test run (exit 127 from the driver).

## Round 3 (2026-12-21): fix list for the review findings

Files changed: fetch-encode.v2.cjs, run-chunks.v2.sh, supervise-chunks.ps1, and this document. fetch-encode.cjs and run-chunks.sh are not changed (the live old run uses them). The transform block (VARIANTS through transform(), including rotatedDims) is byte-identical to fetch-encode.cjs.

- **Free space (MUST 1).** (Round 4: a ship now checks the server root only; see Round 4.) Before each encode attempt and each ship attempt, the driver requires at least **EBAY_COPY_MIN_FREE_GB** (default 12) free on the drive that holds the work folder (`df -Pk`, reported in KB) and on the server root (`df -Pk /` over ssh). Below that, or when either value cannot be read, it logs one driver.log line and exits 8 without starting the step. The encoder checks free space on each heartbeat and drains with reason low-disk (exit 8) below 2 GB on the out drive.
- **Permanent responses (MUST 2).** The server accepts done, gone, too_large, decode_failed and out_of_scope as terminal, with failed as the only retryable status. The mapping is:

  | Outcome | Row status | Retried |
  |---|---|---|
  | 404, 410 | gone | no |
  | 400, 401, 451, 403 without Retry-After, any other 4xx except 408, 425, 429 | gone | no |
  | 200 whose body is not an image | decode_failed | no |
  | transform timeout (MUST 10) | failed | yes |
  | 429, 503, 403 with Retry-After | throttled; failed after 20 throttled responses | yes |
  | 408, 425, 5xx, network error, request timeout, stall | failed after 3 attempts | yes |

  `gone` is the nearest accepted terminal status: the source will not serve the image to this client. A retry of the same request would not succeed. The driver still refuses a chunk whose manifest has failed rows (exit 6), and it says so: "refusing to ship: N manifest rows still failed".
- **Manifest read (MUST 3).** repairManifest reads manifest.tsv with fs.readFileSync and no catch. A manifest that exists but cannot be read stops the run: `fatal` with reason manifest-repair, exit 2. It is not treated as empty.
- **Encoder stall (MUST 4).** The driver judges staleness by the wall-clock age of the encoder log file (its mtime). The heartbeat's sinceProgressSec is not used. The last heartbeat is searched over the whole file (not a 40-line tail), to see a deliberate pause.
- **Ship (MUST 5, SHOULD 13).** The remote command counts the WebP files and runs `mv` only when the count equals 5 x done rows. On a mismatch it exits 9 before the rename. tar excludes manifest.tsv.bak-*, manifest.tsv.tmp-*, encoder.lock.d and encoder.stop. A failed ship removes the server .partial folder (never the promoted folder).
- **Ingest orphan (MUST 6).** After any failed ingest attempt, the driver lists the chunk's container on the server (`docker ps -aq --filter name=^ebay-image-ingest-<chunk>$`), and removes it with `docker rm -f` before the next attempt. It does not assume that a dead ssh session stopped it.
- **Locks (MUST 7).** The driver lock is `driver.lock.d` (mkdir, atomic) with `pid` and `start` files; driver.pid is still written for the supervisor. The encoder lock is `out/cNNNN/encoder.lock.d` (mkdir) with `pid` and `token` files. A stale lock is removed only when its pid and token are unchanged since they were read (re-read just before the removal). The old file lock encoder.lock is no longer created by v2. The supervisor clears either form. Residual window: two processes that both see the same stale record can still race on the last `rm`. Both would have to see the same dead pid and token, and the lock is re-created by whichever wins mkdir.
- **Stop (MUST 8).** The driver polls driver.stop before each step and before each retry attempt, and during an encode it creates out/cNNNN/encoder.stop on the next heartbeat tick (5 s), so the encoder drains (exit 130, rows kept). A ship or ingest that is running finishes its current ssh call; -Stop ends it with the driver tree after 300 s if it has not finished (corrected in round 4). The driver exits 0 with "driver.stop honoured", removes the file, and the chunk is resumed by the next run. -Stop writes driver.stop, waits up to 300 s, then kills only the recorded driver tree.
- **Encoder orphan (MUST 9).** The encoder checks its parent pid (--parent-pid, default its parent) on each 30 s tick, and drains when it is gone. The driver's heartbeat subshell ticks every 5 s and removes its sleep child at exit (the child's pid is recorded in logs/heartbeat-sleep-<pid>.pid).
- **Transform timeout (MUST 10).** Recorded as failed (retryable), not decode_failed.
- **Supervisor path (MUST 11).** -Work is canonicalised to the drive-letter form (C:/copy-work) before any path is built. A missing chunks folder exits 2 with "chunks folder not found" and writes nothing. A relative path exits 2.
- **Atomic temp open (MUST 12).** The temp-file open retries lock errors (EPERM, EBUSY, EACCES) with the same backoff as the rename, in the async writer and in the manifest's sync writer.
- **Work dir (SHOULD 14).** The driver refuses a relative or drive-less work dir (exit 2) and a non-integer EBAY_COPY_MIN_FREE_GB.
- **Source buffers (SHOULD 15).** Fetch concurrency is capped at 40 (BODY_MEMORY_BUDGET 1 GB divided by MAX_SOURCE_BYTES 25 MB), so the bodies held at once stay under 1 GB. The start event logs requestedFetchConcurrency and fetchConcurrency.
- **Out of scope (recorded, not changed).** M-9, the server run counter, see Known limits.

### Round 3 tests

Test folders: C:/copy-work/testv2/round3 only (all runs). Stubs only: a fetch stub replaces the encoder's network (no eBay requests), an ssh stub replaces ssh and runs ship and cleanup commands locally under a test server root, and docker is simulated. PATH shims for ssh and docker fail loudly. No real ssh, docker, S3 or database call was made, and the live C:/copy-work was not written.

- Syntax: node --check, bash -n, the PowerShell parser; ASCII only in the .ps1; LF in the .sh and .cjs.
- Transform block: byte-identical to fetch-encode.cjs (the same two ranges as round 2).
- Encoder status mapping (e1): 404, 403, 400 and 451 gave gone; two 200 PNG gave done (10 WebP files); HTML 200 gave decode_failed; 500 and a network error gave failed; a foreign host gave out_of_scope; the own host was skipped.
- Transform timeout 1 ms (e2): failed, retryable.
- Unreadable manifest (e3): exit 2, fatal reason manifest-repair.
- Stale encoder lock with a dead pid (e4): removed, and released at exit.
- Live encoder lock (e5): a second encoder exited 4, naming the live holder.
- Parent gone (e6, parent pid not running): exit 130, reason parent-gone, on the first 30 s tick.
- encoder.stop (e7): exit 130, reason stop-file, on the first 30 s tick.
- Driver happy path (d4): free space checked before the encode and the ship, 10 WebP files, ingest verified, done marker, server inbox and local folder removed.
- Work dir guard (d1): relative, "/" and a bad EBAY_COPY_MIN_FREE_GB exit 2.
- Free space refusals (d2): local below minimum exit 8 before any encode; server below minimum exit 8 with its own line.
- driver.stop present at start (d3): no step starts, the file is removed, exit 0.
- Ship count gate (d5): the stub removed one _lg file per URL, so the server count was 8 against 10 expected; all five attempts exit 9; the driver exits 4; nothing promoted; .partial removed.
- Orphan ingest container (d6): a container was listed and removed after each of five failed ingest attempts; exit 5.
- Failed row (d7): five encode attempts; refused to ship; exit 6; nothing reached the server inbox.
- driver.stop mid-encode (d8): encoder.stop written on the next tick; the encoder drained with 12 rows kept; the driver exited 0 with "driver.stop honoured"; driver.stop and encoder.stop removed. A second driver started during that run exited 75 (lock held).
- Stale driver lock (d9): removed and logged; the lock is released at exit; no heartbeat sleep file left.
- Silent encoder (d10): the encoder log age was reported each heartbeat and STALLED was logged once per encode attempt (log age 20 s, 35 s, 48 s, 61 s with EBAY_COPY_STALL_S 8); exit 3 after five attempts.
- Supervisor (s2 to s6): a missing chunks folder exits 2 and creates nothing; /c/ and C:\ forms canonicalise to C:/; a relative -Work exits 2; -CheckLegacy exits 0 on a test folder; -Stop with dead recorded pids writes nothing else.
- Supervisor and live driver (s8): -Stop stopped the supervisor by its stop file (it did not restart the driver), the driver drained its encoder and exited 0 within about 30 s, and -Stop reported it gone.

Not tested: the encoder's 2 GB low-disk stop (needs a nearly full drive); a driver killed while its encoder runs (the encoder's parent check after a real driver death); a resume after driver.stop; the -Stop force-kill after 300 s; the supervisor's exit-0 path (a driver that honours driver.stop under a running supervisor); the open retry under a real lock error; a real eBay response; the real server, docker, S3 and the powercfg check. The live C:/copy-work run (old scripts, chunk c0007) was not stopped or changed. Its C: free space fell from about 12.8 GB to about 6 GB during these tests, so check C: before the next real start, since the old driver has no precheck.

### Round 3 functional test run (2026-12-21, T1 to T10) - first pass, superseded in part

Superseded by the second pass below: the T6 result (hard kill: encoder alive 27 s, FAIL) and the statements on a hard kill in Known limits. Everything else in this first pass is kept as recorded.

Folder: C:/copy-work/testv2/round3/r3run (lib.sh helpers, stub/ssh-stub.sh, fake/fake-ebay.cjs, fake/preload.cjs, fake/silent-encoder.cjs, fixtures/). The v2 files under backend/scripts/ebay-image-copy/local/ were run in place. Stubs only. EBAY_COPY_SSH replaces ssh: it runs the ship and cleanup commands with sh under a test server root, answers df, docker ps and sha256sum, and simulates docker rm and docker run (it never runs real ssh or docker). Test env: EBAY_COPY_BACKOFF_SCALE=0, EBAY_COPY_MIN_FREE_GB=0 unless a test sets it. The encoder has no allow-list override, so its eBay host list cannot be changed for tests. For T2 to T9 a NODE_OPTIONS preload sends fetch() for ebayimg.com hosts to a loopback fake, and the encoder's own allow-list check runs unchanged. T1 used the real eBay host.

Results, one line each:

- **T1 encoder parity (PASS).** `head -n 20 sample200.txt` through fetch-encode.cjs and fetch-encode.v2.cjs against real eBay URLs. 100 WebP files byte-identical; manifest rows identical as a set (row order differs because the concurrent completion order differs).
- **T2 kill and resume (PASS).** 60 URLs at --max-rps 1, taskkill /F of the encoder after its first heartbeat (30 rows flushed). Rerun: toProcess 30, resumed 30, stale encoder.lock.d removed and logged. Final: 60 done, 0 failed, 300 WebP files, sizes equal the manifest sizes, 0 temp files, no lock. Before the rerun 160 WebP files were on disk (150 for the 30 flushed rows); the repair removed the 10 extra and they were encoded again.
- **T3 driver retries (PASS).** 30 URLs; stub fails two ships (exit 255, partial folder created) and one ingest (orphan container marker). Ship attempt 3 shipped 150 files; the container was removed before the retry; the chunk then logged "ingest verified", "marked done", and removed out and the inbox. Exit 0.
- **T4 every ingest fails (PASS).** Exit 5; no done marker; out and inbox kept; five container removals; no container left in the stub.
- **T5 lock (PASS).** A second driver exited 75 ("driver pid N is running"). driver.stop ended the first driver with exit 0; driver.lock.d, driver.pid and driver.stop were all gone. A stale lock with pid 999999 was removed and logged, and the run completed.
- **T6 kill and rerun (PARTIAL).** Graceful kill (SIGTERM to the driver): driver exit 130, encoder gone at once, heartbeat subshell gone; rerun toProcess 30, resumed 30; 60 done (PASS). Hard kill (taskkill /F of the driver): heartbeat subshell gone within 3 s; encoder alive 27 s, then it finished its queue (FAIL against "no encoder survives beyond a few seconds"; see Known limits).
- **T7 disk precheck (PASS).** EBAY_COPY_MIN_FREE_GB=100000: exit 8, "local free space is 6093 MB ... below the minimum", no encode log. Server root at 1 MB with minimum 1 GB: exit 8, "server root free space is 1 MB ...". The read-only provenance ssh call runs before the precheck.
- **T8 stop file (PASS).** driver.stop created 6 s into an encode of 60 URLs: encoder stop-file at 34 rows, exit 130 (about 20 s after the file, at its tick); driver exit 0 with "driver.stop honoured"; no done marker; out kept; driver.stop removed; no encoder left. A stop after the last row encodes, does not ship, and exits 0.
- **T9 permanent HTTP (PASS).** 404, 403 without Retry-After, 400 and 451 became gone; a 200 HTML page became decode_failed; the three good rows were done. The chunk shipped and ingested (8 rows, 3 uploaded, failed 0), exit 0. A transient 500 became failed; the driver logged "refusing to ship: 1 manifest rows still failed after 5 encode attempts", exit 6, folder kept, no done marker.
- **T10 supervisor (PASS, keep-awake partly).** -DryRun: exit 0, file list, sizes and mtimes unchanged. -Status: exit 0. /c/ and backslash forms: exit 0. Missing chunks folder: exit 2. Relative path: exit 2. -Stop on a supervisor the test started: supervisor exited on its stop file within 2 s; driver stopped 17 s later with exit 0; no done marker; supervisor.pid and driver.stop removed. supervisor.log shows "keep-awake request set ... previous thread state 0x80000000" and "keep-awake request released ... 0x80000001" and "supervisor exiting". The system-side request cannot be read without elevation: powercfg /requests returned "Invalid Parameters" from a non-elevated shell.

Extra checks against the fix list:

- MUST 2 throttle: a 429 with Retry-After 1 is throttled (5 s pause) and then done. A redirect to example.org is out_of_scope.
- MUST 3: manifest.tsv as a directory: exit 2, fatal reason manifest-repair (EISDIR); the directory is not overwritten.
- MUST 4: a silent encoder (one heartbeat claiming sinceProgressSec 0, then no output): STALLED after 10 s by log age, logged once.
- MUST 5: one WebP dropped from the ship stream: server count 99 against 100, exit 9, retry shipped 100; no .partial left.
- MUST 14: work '' , 'relative/work' and '/' each exit 2.
- SHOULD 15: --fetch-concurrency 64 is recorded as fetchConcurrency 40.
- Resume after driver.stop: rerun finished the chunk (60 done, exit 0).
- The transform() body (71 lines), rotatedDims and VARIANTS are byte-identical to fetch-encode.cjs (checked after the edits). run-chunks.v2.sh and fetch-encode.v2.cjs have LF line endings (no CR bytes); supervise-chunks.ps1 has only ASCII bytes.

Changes made in this run: run-chunks.v2.sh prints free-space figures in MB (the GB figure printed "0 GB" for a nearly empty server root), and finish_chunk's remote inbox delete now has the same 120 s timeout as the other cleanup calls. No other v2 file changed.

Not tested: the encoder's 2 GB low-disk stop (needs a nearly full drive, and C: must not be filled while the live run uses it); the -Stop force kill after 300 s; the open retry under a real lock error; the real server (docker, S3, ingest); the system-side keep-awake state; a real eBay throttle (only the single 429 path above was run).

Operational note: C: had about 5 to 6 GB free at the end of this run. The default EBAY_COPY_MIN_FREE_GB of 12 is above that, so a real start now exits 8 at the first encode precheck until space is freed.

Verdict: not passed overall, because T6 hard kill does not meet "no encoder survives beyond a few seconds". A 5 s parent poll would meet it; it would change the 30 s wording of MUST 9, so that needs an owner decision.

### Round 3 functional test run, second pass (2026-12-21, testv2/round3)

Folder: `C:/copy-work/testv2/round3`. Scripts: `tests/t1.sh` to `tests/t9.sh`, `tests/t10.ps1`. The stub is `stub/ssh-stub.sh` (EBAY_COPY_SSH): it answers df, docker ps, docker rm and sha256sum, runs ship and cleanup commands with sh against `STUB_ROOT/copyjob` (standing in for `/home/ubuntu/copyjob`), and simulates the ingest's finished event. It never runs the real ssh or docker. Failures are counted in `STUB_ROOT/fail_ship` and `STUB_ROOT/fail_ingest`. The live driver (c0008 at the time) was not touched. The encoder has no host-list override, so T2 to T8 fetched real eBay images; T9 used a real eBay CDN 404.

Each test is run as `bash C:/copy-work/testv2/round3/tests/tN.sh` (T10: `powershell -File tests/t10.ps1`). Results, one line each:

- **T1 encoder parity (PASS).** Command: `t1.sh`. First 20 URLs of sample200.txt through fetch-encode.cjs and fetch-encode.v2.cjs. 100 WebP files byte-identical (sha256); 20 manifest rows identical after sort.
- **T2 kill and resume (PASS).** Command: `t2.sh`. 60 URLs. The encoder (node pid) was killed with taskkill /F once 100 WebP files existed (20 rows). The manifest on disk still held only the header (it flushes every 100 rows or on the 30 s heartbeat), so the rerun resumed 0 rows and encoded all 60 again; the 20 rows' files were dropped by the repair. Rerun: stale encoder.lock.d removed (1 event). Final: 60 done, 0 failed, 300 WebP files, sizes equal the manifest, 0 temp files, no lock. (A first attempt killed a bash wrapper, not node; the script was corrected.)
- **T3 driver retries (PASS).** Command: `t3.sh`. One 30-URL chunk; the stub fails ship 1 and 2 (exit 255, .partial created) and ingest 1 (container left). Ship 3 shipped 150 WebP files; the .partial folder was removed after each failed ship; the ingest container was removed before the retry; attempt 2 logged "ingest verified: rows 30, uploaded 30, failed 0", then "marked done", then exit 0. Order checked in driver.log.
- **T4 every ingest fails (PASS).** Command: `t4.sh`. Exit 5 after 5 ingest attempts; no done marker; out folder kept; the stub container was removed after each attempt (0 left).
- **T5 lock (PASS).** Command: `t5.sh`. A second driver exited 75 ("refusing to start: driver pid N is running (driver.lock.d)") while the first ran. The first exited 0; no lock left. A stale driver.lock.d with pid 999999 was removed ("removing stale driver lock") and the run exited 0.
- **T6 kill and rerun (PASS after a fix).** Command: `t6.sh`. 60 URLs at 1 request/s. The driver was hard-killed (taskkill /F, no /T) with 30 rows flushed. Encoder gone 5 s after the kill; heartbeat subshell and driver processes gone 6 s; heartbeat sleep child gone 6 s. Rerun: exit 0, toProcess 30 and resumed 30, 60 rows ingested (rows 60, uploaded 60), done marker, no lock, no heartbeat sleep file. Before the fix (first run of this test): the encoder ran on for about 30 s until its own parent check, then drained: FAIL. The fix is in run-chunks.v2.sh: the heartbeat subshell stops the encoder when the driver is gone, and the driver removes stale heartbeat sleep-pid files at start.
- **T7 disk precheck (PASS).** Command: `t7.sh`. EBAY_COPY_MIN_FREE_GB=99999: exit 8; one line "refusing to start: local free space is N MB ... below the minimum of 99999 GB"; no encode log; no ship or ingest call. One read-only provenance ssh call happens before the precheck (log_provenance). Run with the default minimum on this PC: exit 8 with C: at 5.4 GB free (below 12 GB).
- **T8 stop file (PASS).** Command: `t8.sh`. 60 URLs at 1 request/s; driver.stop created after about 12 rows. The driver logged "driver.stop found: asking the encoder to stop", the encoder finished with stopped true and reason stop-file, the driver logged "driver.stop honoured" and exited 0. No done marker; out folder kept (38 of 60 rows); driver.stop removed; encoder pid gone 3 s after the driver exit.
- **T9 permanent HTTP (PASS).** Command: `t9.sh`. Chunk = `https://i.ebayimg.com/round3-probe-404/x.jpg` (real CDN 404) plus 5 good URLs. The 404 row is `gone` with http_status 404; failed 0; ingest rows 6, uploaded 5, failed 0; the chunk was not blocked (done marker, exit 0). The 403, 400, 401 and 451 mappings are code-reviewed only: they go through the generic 4xx branch of fetchSource, which returns the same terminal `gone` status as the 404 branch.
- **T10 supervisor (PASS, keep-awake from the log only).** Command: `t10.ps1`. -DryRun with C:/ and /c/ forms: exit 0, nothing created. A folder without chunks: exit 2. Relative -Work: exit 2. -Status: exit 0. A supervisor started on the test folder with the stub: -Stop asked it to stop (its stop file), it exited within 1 s; the driver was asked through driver.stop, honoured it after its encode (exit 0), and the -Stop exit was 0. supervisor.log shows "keep-awake request set (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) ... 0x80000000" and "keep-awake request released (ES_CONTINUOUS only) ... 0x80000001". `powercfg /requests` needs an elevated shell, so the OS-level request could not be checked.

Extra checks against the fix list (this pass):

- MUST 3: an unreadable manifest.tsv (a directory) stops the encoder with exit 2 and a "fatal" event with reason manifest-repair (EISDIR). The file is not overwritten.
- MUST 10: --transform-timeout-ms 1 gives rows with status `failed` and the error "transform did not finish in 1 ms" (retryable), not decode_failed.
- SHOULD 14: an empty, relative (`relative/work`) and POSIX non-drive (`/data/work`) WORK each exit 2.

Changes in this pass (run-chunks.v2.sh only): the heartbeat subshell stops the encoder (taskkill /T /F) when the driver is gone, within one tick; the driver removes stale heartbeat sleep-pid files after taking the lock; the header comment says so.

Not tested in this pass: a real 403, 400, 401 or 451 response (code only); a non-image 200 from a real host (code only); the encoder's 2 GB low-disk stop (needs a nearly full drive); the -Stop force kill after 300 s; the open retry under a real lock error (MUST 12, code only); a count mismatch at ship (MUST 5, tested in the first pass); the OS-level keep-awake state; the real server (docker, S3, ingest).

Owner decisions and risks:

- **MUST 1 ship check (deviation kept).** The driver checks the local drive before each encode, and the server root before each encode and each ship. It does not check the local drive before a ship. A literal local check before the ship would fail right after every encode, because the encode writes about 10 GB to the same drive. Confirm this deviation, or choose another rule (for example a smaller local minimum before ship).
- **Disk.** C: had 5.4 GB free at the end of this pass. The default minimum of 12 GB means a real driver start exits 8 until about 12 GB is free on C:, or EBAY_COPY_MIN_FREE_GB is set lower on purpose.
- **Live driver (not touched).** At the time of this pass the live run was on c0008 with the old scripts: 50,000 WebP files had been encoded (ship and ingest pending). The old driver has no free-space check and its encoder has no 2 GB stop.

## Round 4 (2026-12-21): fix list from the round-3 verification

Files changed: fetch-encode.v2.cjs, run-chunks.v2.sh, supervise-chunks.ps1, and this document. Not changed: fetch-encode.cjs and run-chunks.sh (the live old run uses them), copy-ebay-images.cjs, and CHANGELOG.md (not in the file list for this round; see Owner decisions). The transform block is still byte-identical to fetch-encode.cjs: the VARIANTS array and the rotatedDims-to-transform span have the same SHA-256 in both files.

### MUST items

- **MUST 1, free space: implemented with one deliberate deviation (owner decision).** Before each encode the driver checks EBAY_COPY_MIN_FREE_GB (default 12) on the local drive and on the server root. Before each ship it checks the server root only. The deviation: a ship writes nothing locally, and the encode before it has just used the chunk's space (about 10 GB, see Owner decisions), so a local check before ship fails on the drive the chunk itself filled. This is review F1. A value that cannot be read gives exit 8 (local) or exit 9 (server, over ssh).
- **MUST 2, permanent responses: implemented.** Mapping as in round 3, plus the block-storm breaker (review F2):
  - Block-class outcomes are 401, 403 without Retry-After, 407, 451, and a non-image body on 200. 404 and 410 are normal and are not counted.
  - The window is the last 100 final outcomes. At 10 block-class outcomes the window is suspect: block-class URLs are written as failed ("suspected block"), so the chunk cannot ship clean during a storm. At 40 the run stops with exit 9 and block-class URLs get no row, so they are fetched again on the next run.
  - The thresholds are constants in fetch-encode.v2.cjs (BLOCK_WINDOW, BLOCK_SUSPECT, BLOCK_TRIP). The heartbeat and finished event carry the per-status counts (http), blocksInWindow and blockTripped.
  - An empty 200 body is failed (retryable). A line that is not a URL is out_of_scope (review F3). Both are accepted terminal or retryable statuses on the server.
- **MUST 3, manifest read: unchanged.** repairManifest and the new repairInflight read with no catch. An unreadable manifest is a fatal run.
- **MUST 4, encoder stall: implemented, including the paused branch (review F4).** The driver judges staleness by the encoder log's mtime in both the paused and the running branch. A paused encoder whose log is older than EBAY_COPY_STALL_S is reported STALLED.
- **MUST 5, ship count gate: unchanged** (round 3 test, re-run in round 4 as D1 and D3).
- **MUST 6, orphan ingest container: implemented (review F8).** A container of the chunk that is still running (left by an earlier driver) is waited for, not counted as an attempt, polling every EBAY_COPY_ORPHAN_POLL_S (default 60). After EBAY_COPY_INGEST_TIMEOUT_S it is removed (docker rm -f). After any failed ingest attempt the leftover container is removed before the retry, as before. The ship waits the same way, so a ship never replaces a folder an ingest is reading.
- **MUST 7, lock races: implemented (review F9, F10).** Both locks are still atomic mkdir locks. A stale lock is moved aside with one rename, then its pid and token (or, for a lock with no record, its age) are checked on the moved folder. A lock that does not match is renamed back. The window left is another process creating the lock in the instant between the two renames. A lock with no record is stale after 60 s in both the driver and the encoder.
- **MUST 8, stop file: implemented (review F6, F13, F14).** The heartbeat sets its stop flag only after the encoder.stop write succeeds, so a failed write is retried on the next tick. A pid read from a state file is checked again right before a -Stop kill. A supervisor refuses to start (exit 3) while driver.stop exists and the driver it names is still alive.
- **MUST 9, encoder parent check: kept at 30 s (the MUST wording).** Open owner decision (R3-F1 and R3-F4): a 5 s poll would end an orphaned encoder within seconds and shorten a stop by up to 25 s. Not changed in this round.
- **MUST 10, transform timeout: unchanged** (failed, retryable). The inflight marker is removed on every path.
- **MUST 11, supervisor path: unchanged** (canonical drive-letter form; a missing chunks folder exits 2).
- **MUST 12, atomic open retry: unchanged** (the async and sync writers both retry EPERM, EBUSY and EACCES).
- **SHOULD 13, tar excludes: done.** manifest.tsv.bak-*, manifest.tsv.tmp-*, encoder.lock.d, encoder.stop and inflight are excluded. A failed ship still removes the server .partial folder.
- **SHOULD 14, work guard: done** (review F21). Only a drive-letter path is accepted after conversion; a POSIX path such as /data is refused (exit 2).
- **SHOULD 15, source buffers: unchanged** (fetch concurrency capped at 40).

### Other review findings (round 3 verification)

- F4 paused branch: fixed (see MUST 4).
- F5 poison-pill URL: fixed. Each transform writes out/cNNNN/inflight/<digest> before it runs and removes it after. A marker left at startup is one crash; at CRASH_LIMIT (3) the URL gets decode_failed ("transform ended the encoder process 3 times (crash suspect)"). Each crash marks every URL in flight at that moment, so an innocent URL can collect a count too. The limit is 3, not 2, so one coincident crash cannot mark an innocent URL decode_failed.
- F7 ship timeout: the ship limit is the larger of EBAY_COPY_SHIP_TIMEOUT_S (floor 3600) and the manifest bytes at 512 KB/s. Each ship logs its limit and its throughput.
- F11 supervisor restarts: driver exit 1, 2 and 8 stop the supervisor with the same code. Windows did not report the exit code of this bash process in testing, so the supervisor reads the driver's own last line ("driver exit N") when that line is newer than the driver's start.
- F12 remote inbox delete: already had a 120 s timeout in round 3.
- F15 unreachable server: exit 9, not 8.
- F16 dead transform worker: an idle worker that has exited is dropped, not reused.
- F17 empty 200: failed (retryable).
- F18 pause budget: throttle and breaker pauses are summed per run; past 2 h the run stops with encoder exit 10.
- F19 driver.log reason: after a failed encoder attempt the driver copies the encoder's last fatal or exit line into driver.log.
- F20 ship already done: state/cNNNN.shipped plus a read-only server count check let a later run skip a ship that already completed.
- R3-F2 encoder.lock.d held: the driver waits up to 150 s for the lock to clear before giving up with 75.
- R3-F3 (C: space): an operational fact, not a code defect. See Operational state.
- R3-F5 (CHANGELOG): not updated; see Owner decisions.
- F1, F2, F3, F5, F6, F7, F8, F9, F10, F11, F13, F14, F15, F16, F17, F18, F19, F20, F21, F22: all addressed as above (F12 was already fixed).
- F22 (quoted work path with a space): the supervisor parses quoted and bare work arguments (Get-DriverWorkArg). Tested with the parser on sample command lines.

### Tests (2026-12-21, stubs only)

Folders: C:/copy-work/testv2/round3/r4run (fake eBay on 127.0.0.1 through the round-3 preload, the round-3 ssh stub, and a new empty-body path /tempty/ on the fake). No real eBay, ssh, docker, S3 or database call was made. No file under C:/copy-work was written except inside testv2/round3/r4run. The live old driver and its files were not touched.

- Syntax: node --check on fetch-encode.v2.cjs, bash -n on run-chunks.v2.sh, PowerShell parser on supervise-chunks.ps1 (0 errors), ASCII only in the .ps1, no CR bytes in the .cjs or .sh.
- Encoder (e-tests): E1 150 URLs with 403 trip the breaker (exit 9, 9 gone, 30 failed, 0 done, block-suspected logged); E2 five 403 among 45 normal URLs (exit 0, 5 gone, 45 done); E3 status map (scheme-less line and foreign host out_of_scope; HTML 200 decode_failed; 404, 400, 451 gone; 500 and empty 200 failed; throttled once then done; normal done); E4 inflight (one earlier crash processed, two earlier crashes decode_failed, folder empty after the run); E5 dead-pid encoder lock removed, no tomb left; E5b record-less encoder lock older than 60 s removed. All pass.
- Driver (d-tests, d-tests2): D1 happy path (ship limit 3600 s floor, server-only free space line); D2 orphaned ingest container waited out without using an attempt; D3 failed ship retried; D4 ingest failing five times keeps the shipped marker, the next run skips the ship and finishes; D5 server unreadable exits 9 before any encode; D6 dead-pid driver lock removed; D6b record-less driver lock older than 60 s removed; D7 work guard (empty, relative, /data/x, / refused with exit 2; /c/ form accepted); D8 driver.stop during an encode: exit 0, no done marker, stop file removed; D9 dry run writes nothing; D10 ship limit raised from a 1 s floor to the manifest bytes; D11 orphan container removed after EBAY_COPY_INGEST_TIMEOUT_S, then ingest verified; D12 EBAY_COPY_ORPHAN_POLL_S=0 refused. All pass.
- Supervisor: S1 -Status exit 0; S2 -DryRun exit 0 and writes nothing; S3 -CheckLegacy exit 0; S4 missing chunks folder exit 2; S5 relative work exit 2; S6 posix form accepted; S7 quoted work path with a space parsed; S8b driver exit 8 stops the supervisor with 8 after 33 s (round 4 fix; before the fix it restarted three times and gave up with 4); S9 supervised happy path to exit 0 (34 s); S10 supervisor start refused with exit 3 while driver.stop was pending on a live driver, then the driver honoured the stop with exit 0.

### Not tested (code reviewed only, or not reachable with stubs)

- The 2 GB encoder low-disk stop (needs a nearly full drive) and the 2 h pause budget (needs a long throttle).
- The F6 write-failure retry, the F13 identity recheck in a real pid reuse, the F16 dead idle worker, the F19 copied reason on a real crash, and the R3-F2 150 s lock wait with a live holder.
- The lock race itself (two drivers reaching the rename window at once).
- A transform that ends the process for real (E4 plants the markers instead).
- The -Stop force kill after 300 s, the real server (docker, S3, ingest), and the powercfg keep-awake check.

### Owner decisions

1. **MUST 1 ship deviation** (see above). Confirm that the server-only check before ship is acceptable, or say which local threshold to use instead.
2. **Free-space default.** A full chunk is about 10 GB on C:. The live chunk c0008 had 5,542 rows and 5.43 GB at about 1 MB per URL, so later chunks are much larger than c0000 (265 KB per URL). With a 12 GB minimum before the encode, the chunk would leave about 2 GB, which is the encoder's own hard stop. For a real start, use EBAY_COPY_MIN_FREE_GB=15 (about 10 GB for the chunk, 2 GB floor, margin), or decide another value. The default was not changed, because the MUST sets 12.
3. **MUST 9 parent poll.** 30 s (as written) or 5 s (ends an orphaned encoder sooner).
4. **CHANGELOG.md.** Not updated: it was not in this round's file list. Add an entry when the owner allows that file.

### Operational state at the end of round 4

- The live old driver (run-chunks.sh, fetch-encode.cjs, work folder C:/copy-work) was not stopped or changed. Its last line at the time of this round: c0007 ingested and done at 06:31:16Z; c0008 encoding (5,542 of about 10,000 rows, 5.43 GB, when measured). That driver has no free-space check, so it can fill C: and fail with ENOSPC. Check C: before the next step.
- C: had about 11.8 GB free at 06:41Z. Under v2's default of 12 GB, a real start would refuse at the first encode with exit 8.
- A real start of the v2 supervisor on C:/copy-work must wait until the old run has stopped at a chunk boundary (supervise-chunks.ps1 -CheckLegacy exits 3 until then).

### Known limits (round 4)

- The lock rename window and the 30 s parent poll are as described under MUST 7 and MUST 9.
- The server counter double-count (M-9) is still out of scope: it needs a change to copy-ebay-images.cjs and a redeploy.
- ~~Encoder exit 9 (block suspected) and exit 10 (pause budget) are retried by the driver like any failed encode attempt.~~ **Superseded 2026-12-21 (round 5, R3-G):** the driver no longer retries them. It stops the chunk with exit 12 and the supervisor stops with 12. See Round 5 below.
- A URL whose transform crashes the process three times is recorded decode_failed. An image that would only crash on a retry still needs a person to look at it if its row matters.

## Round 5 (2026-12-21): fix list from the round-3 verification (fix round 3)

Files changed: fetch-encode.v2.cjs, run-chunks.v2.sh, supervise-chunks.ps1, and this document. Not changed: fetch-encode.cjs, run-chunks.sh (the live old run uses them), copy-ebay-images.cjs, CHANGELOG.md. The transform block is still byte-identical to fetch-encode.cjs: the VARIANTS and CANONICAL constants, and the rotatedDims-to-transform functions, were extracted from both files and diffed (no differences).

### MUST items

- **MUST 1, free space: implemented, with one owner decision.** The driver checks the local drive and the server root before each encode (exit 8 or 9, nothing started). Before each ship it checks the server root. A local check before ship is available as EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP=1 (the literal wording); it is off by default because the encode before a ship has just used about 10 GB of the same drive (owner decision 1). The encoder drains and exits 8 below 2 GB on the out drive. EBAY_COPY_MIN_FREE_GB is documented in the driver header.
- **MUST 2, permanent responses: implemented.** 404 and 410 are gone. 400, 401, 403 without Retry-After, 451 and other 4xx (not 408, 425, 429, throttled 403) are gone. A non-image body on a 200 is decode_failed (block class). 408, 425, 5xx, network errors and stalls stay failed and retryable, and 429, 503 and 403 with Retry-After are throttled. The status set was checked against TERMINAL_STATUSES in copy-ebay-images.cjs (done, gone, too_large, decode_failed, out_of_scope). An empty 200 body is failed, not decode_failed (owner decision 2).
- **MUST 3, repairManifest: implemented (unchanged).** The manifest is read with no catch. A manifest that exists but cannot be read stops the encoder with reason manifest-repair (exit 2), and the driver reports the encoder's last line.
- **MUST 4, encoder stall: implemented (unchanged).** The driver judges staleness by the wall-clock age of the encoder log (file mtime), and reads the last heartbeat from the whole file, so no heartbeat is lost. sinceProgressSec is informational only.
- **MUST 5, ship promotion: implemented (unchanged).** The remote command receives the expected WebP count, counts the .partial folder, and renames it only when the count matches. A mismatch exits 9 before the mv, and the driver then removes the .partial folder.
- **MUST 6, orphaned ingest container: implemented (unchanged).** After any failed ingest attempt, the driver runs docker ps -aq with a name filter and then docker rm -f. Before each ship and ingest it waits for a running container of the chunk.
- **MUST 7, stale locks: implemented, extended (R3-A, R3-D).** Both the driver (mkdir driver.lock.d) and the encoder (mkdir encoder.lock.d) move a stale lock aside, re-read the moved record and delete it only when the record is the one that was read. An incomplete record (empty, or a pid without a token) is stale only after the lock folder is over 60 s old, and it is removed with the values as read (before this round a pid without a token could never be cleared). The driver waits up to about 80 s (40 tries) and the encoder up to about 100 s for that age. The supervisor's Clear-StaleEncoderLocks fails closed (R3-D): a lock is removed only when its pid is not running, its command line is readable and is not an encoder, or its record is incomplete and over 60 s old. It moves the lock aside before deleting, like the driver.
- **MUST 8, stop file and -Stop: implemented.** The driver polls <work>/driver.stop between steps and on each 5 s tick of its heartbeat, which creates out/cNNNN/encoder.stop so the encoder drains. It finishes the current step and exits 0 with "driver.stop honoured". -Stop writes the supervisor's stop file and waits 45 s, then writes driver.stop and waits up to 300 s, then kills only the recorded driver tree, identity-checked (see R3-C below and the stop test in Round 5 tests).
- **MUST 9, encoder orphan: implemented.** The encoder checks its parent pid every 30 s (watchTick) and drains when it is gone. The driver's heartbeat subshell (5 s tick) stops the encoder with taskkill /T /F when the driver is killed, and it is removed with its sleep child on exit (stop_heartbeat in the exit trap). Owner decision 5 covers the 30 s poll.
- **MUST 10, transform timeout: implemented (unchanged).** A timeout is recorded as failed (retryable) with the error "transform did not finish in N ms", not decode_failed.
- **MUST 11, supervisor path: implemented.** The supervisor canonicalises -Work to the drive-letter form. A missing chunks folder is an error (exit 2). The driver also refuses a missing chunks folder and a folder with no cNNNN.txt file (exit 2), before it creates anything (R3-B).
- **MUST 12, writeAtomic open: implemented.** The temp file open is retried with the same backoff as the rename (openWithRetry). The manifest's synchronous write uses openSyncWithRetry.
- **SHOULD 13, tar excludes: implemented.** manifest.tsv.bak-* and manifest.tsv.tmp-* (and encoder.lock.d, encoder.stop, inflight) are excluded from the ship. The server .partial folder is removed when a ship fails.
- **SHOULD 14, WORK guard: implemented.** An empty or non-absolute WORK is refused with exit 2.
- **SHOULD 15, source buffers: implemented.** Fetch concurrency is capped at BODY_MEMORY_BUDGET / MAX_SOURCE_BYTES = 40 bodies (1 GB at 25 MB each).

### Review findings addressed

- **R3-A, partial lock records:** fixed in both encoder and driver (see MUST 7). An empty record is read as incomplete, not as a pid.
- **R3-B, missing chunks folder:** the driver refuses with exit 2 before it creates state, logs or out. A folder with no cNNNN.txt files is refused the same way. The exit trap writes "driver exit N" to driver.log only when the work folder already exists.
- **R3-C, supervisor stop identity:** the supervisor's 45 s wait and its force kill of the supervisor now use Test-SupervisorAlive (command line), and the kill is rechecked just before it.
- **R3-D, lock cleanup fail-open:** fixed (see MUST 7).
- **R3-E / F1, ship check deviation:** owner decision 1. Toggle added (EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP).
- **R3-F, done marker write failure:** the marker write is retried 5 times with a growing wait. If it still fails, the driver exits 11 (not 1, which the supervisor reads as a bad chunk file). The chunk was verified and ingested, and the next run re-verifies it: its ingest rewrites the same S3 keys, and the server inbox is kept until the marker exists. The supervisor restarts on 11.
- **R3-G, encoder exit 9 and 10:** no longer retried. The driver stops the chunk with exit 12 and the supervisor stops with 12 (it needs a person). This changes the round-4 behaviour recorded in Known limits.
- **R3-H, server unreachable at the orphan-container check:** the ship and ingest return exit 9 at once, without using an attempt, so the supervisor restarts the step later. Before this round they counted as ordinary failures and ended as exit 4 or 5.
- **R3-I, 401/403 permanent on first sight:** kept as the MUST 2 mapping. The block-window rule (round 4) holds these back as failed once the window is suspect. Owner decision 3.
- **F2 (encoder not stopped on a hard kill):** already fixed in round 3 and re-checked by test T6 in round 3.
- **F3 (C: free space):** operational, not code (see Operational state below).
- **F4 (provenance ssh before the precheck):** left as is. It is a read-only call, and no encode, ship or ingest starts before the precheck.
- **F5 (four node fake-ebay processes from an earlier test folder, r4run):** not started by this round and not killed.
- **F6, F7, F8:** documented under Known limits and Not run this round.

### Bug found by the round-5 stop test

- **Invoke-Stop used a stale state file.** When logs/supervisor-state.json named pids that were no longer running, -Stop used them and never read supervisor.pid or driver.pid, so it stopped nothing while the live supervisor ran. Now each pid, from the state file or from its pid file, is taken only when it is live as the right kind of process (Test-SupervisorAlive or Test-V2DriverFor). Found by T10d (see below).

### Round 5 tests (stubs only, no real ssh or docker, no eBay or S3 writes except the stub)

- **TA** (driver.lock.d with pid 999999, no start record, 2 h old): removed as incomplete and stale; the run finished, exit 0.
- **TB** (missing chunks folder; a folder with no cNNNN.txt): exit 2 both times, the refusal line names the folder, no state, logs or out folder created.
- **TC** (encoder.lock.d with pid 999999, no token, 2 h old): the encoder logged stale-lock-removed (reason: incomplete record for over 60 s), finished, exit 0, and left no lock.
- **TH** (the stub answers df but fails docker ps): ship stopped before any attempt, exit 9, no done marker, local out kept.
- **T3** (ship and ingest retries, from round 3): exit 0, the order ingest verified < marked done < driver exit held, out and inbox removed.
- **T5** (driver lock): second driver exit 75, first driver exit 0, stale lock with a dead pid recovered.
- **T8** (stop file during an encode): driver exit 0, encoder not alive afterwards, out kept, driver.stop removed.
- **T10a/a2/a3/a4/b** (supervisor DryRun, MSYS and C:/ forms, missing chunks, relative -Work, -Status): all as expected.
- **T10d as written in round 3** failed. The test started the supervisor and ran -Stop before the supervisor had written its state, and its wait loop matched an old "encode attempt 1 of" line left in driver.log. The test was not changed (it is round-3 test code), and its result is superseded by the stop test below.
- **Stop test with a stale state file** (tests-r3b/stop2 run inline; fresh "started the driver" line, then -Stop): the supervisor exited, the driver exited 0 after its stop request, and no driver or encoder was left. Exit 0.
- **Syntax and parity:** node --check (fetch-encode.v2.cjs) OK; bash -n (run-chunks.v2.sh) OK; PowerShell parser (supervise-chunks.ps1) 0 errors; ASCII only in the .ps1; LF only in .sh and .cjs; transform block identical to fetch-encode.cjs.

### Not run this round (code reviewed only)

- Real 400, 401, 403, 451 responses (the path is the same as 404 and 410 in the mapping, but it was not run).
- A block storm reaching encoder exit 9 or 10, and so the driver exit 12 path.
- The done-marker write failing (exit 11) under a real lock error.
- The -Stop force kill after 300 s, the encoder's 2 GB stop, and the OS-level keep-awake request (powercfg needs an elevated shell).

### Owner decisions (round 5)

1. **Local free space before ship.** Off by default. EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP=1 gives the literal MUST 1 wording. With the 12 GB minimum and a chunk of about 10 GB on the same drive, the switch stops each chunk before its ship unless the drive has about 22 GB free.
2. **Empty 200 body.** Kept as failed (retryable), because a truncated CDN answer is more likely transient than permanent. Change to decode_failed if the owner reads MUST 2 as covering it.
3. **401, 403 without Retry-After, 451 and 400 when isolated.** Recorded as gone on the first response (MUST 2). The block-window rule holds them back as failed once the window is suspect. A URL that eBay refused once is not fetched again until its row is removed by hand.
4. **Exit 12 stops the supervisor.** A block storm or the pause budget now needs a person. Round 4 retried them.
5. **MUST 9 parent poll.** Still 30 s (round 4, open).

### Operational state at the end of round 5

- The live old driver (run-chunks.sh, fetch-encode.cjs, C:/copy-work) was not stopped or changed. It was encoding c0008 at the time of the tests (c0007.done present; c0008 folder present).
- C: had about 5.4 to 5.7 GB free during the tests. A real v2 start exits 8 at the first encode precheck until about 12 GB is free on C:, or EBAY_COPY_MIN_FREE_GB is set on purpose.
- A real v2 start on C:/copy-work still has to wait until the old run has stopped at a chunk boundary (supervise-chunks.ps1 -CheckLegacy exits 3 until then).

### Known limits (round 5)

- M-9, the server counter double-count on re-ingest, is still out of scope (it needs a change to copy-ebay-images.cjs and a redeploy).
- The round-3 T10d wait in tests/t10.ps1 is still racy; the stop test above is the one to use.
- The encoder keeps its 30 s parent poll (owner decision 5); a hard kill of the driver is still covered by the driver's own 5 s heartbeat stop.

### Functional re-test of the v2 files, 2026-12-21 (fix list round 3)

Folder: `C:/copy-work/testv2/round3/v2-20261221` (lib.sh, verify-out.sh, t1.sh to t10.sh, stub/ssh-stub.sh, fake/fake-ebay.cjs, fake/preload.cjs). No code change was needed in this round: the MUST items were already in the v2 files, and the tests below exercised them. The stub runs the remote commands locally with `/home/ubuntu/copyjob` rewritten to `STUB_ROOT/copyjob`, simulates `docker run`, `docker ps` and `docker rm`, and never runs real ssh or docker. T1 to T8 fetched real eBay hosts.

| Test | Result on 2026-12-21 |
|---|---|
| T1 encoder parity (20 URLs, old and v2 encoders) | PASS: 100 WebP files byte-identical; manifests identical (20 done rows) |
| T2 kill and resume (60 URLs, kill at about 20 rows) | PASS: rerun gives 60 done, 300 WebP, no duplicate digest, no size mismatch, no temp file, no lock |
| T3 driver retries (30 URLs, 2 ship failures, 1 ingest failure) | PASS: exit 0; orphan container removed before the retry; done marker written after "ingest verified"; out and inbox removed afterwards |
| T4 every ingest fails | PASS: exit 5; no done marker; out and inbox kept; 5 container removals, 0 orphans left |
| T5 lock | PASS: second driver exit 75 while the first is in its ingest; first exits 0; no lock left; stale lock with pid 999999 removed |
| T6 kill and rerun (kill -9 of the driver at 30 done rows) | PASS: driver, heartbeat and encoder gone 4 s after the kill; rerun resumed 30 rows; none of the 30 pre-kill WebP files rewritten; stale driver lock recovered; exit 0 |
| T7 disk precheck (EBAY_COPY_MIN_FREE_GB=100000) | PASS: exit 8, one driver.log line, no encode log, no ship or ingest call |
| T8 stop file (driver.stop 5 s into an encode) | PASS: exit 0 with "driver.stop honoured"; no done marker; out kept with 46 of 60 rows; driver.stop removed; no encoder left |
| T9 permanent HTTP (404, 403, 451, 400, 200 text/html, 200 PNG) | NOT TESTED AS SPECIFIED: the encoder has no allow-list override. A NODE_OPTIONS preload sent the fetches to a loopback fake, and the encoder's host checks still ran on the real names. Under that variant: 404, 403, 451, 400 became gone; 200 text/html became decode_failed; the 2 PNG rows became done; 0 failed rows; the chunk shipped, ingested and was marked done |
| T10 supervisor | PASS: -DryRun and -Status exit 0 on testv2/round3/work and the listing did not change; a folder without chunks exits 2 and nothing is created; -Stop on a supervisor started by the test exits 0, the driver honours driver.stop, and the log shows the keep-awake request set and then released. The OS power request cannot be read without an elevated shell (powercfg /requests: Invalid Parameters) |

Direct checks (no driver): MUST 3, an out\manifest.tsv that is a folder, exits 2 with reason manifest-repair (EISDIR); MUST 9, a dead --parent-pid makes the encoder drain and exit 130 (reason parent-gone) after 35 s; MUST 10, a 1 ms transform timeout gives failed rows with "transform did not finish in 1 ms" (retryable); SHOULD 14, a relative work dir and "/" both exit 2 and create nothing.

Not exercised in this round (code read only): the encoder's 2 GB low-disk stop (needs a nearly full drive); the STALLED line for a silent encoder (MUST 4); the server count-mismatch branch that exits 9 before the mv (MUST 5); the open retry under a real lock error (MUST 12); the tar excludes of manifest.tsv.bak-* and manifest.tsv.tmp- (SHOULD 13); the -Stop force kill after 300 s.

Owner decisions still open:
- The ship's local free-space check is off by default (EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP=0). The literal MUST 1 wording would refuse every ship after a 10 GB encode on a 13 GB drive.
- While a block storm is suspected (10 or more block-class outcomes in the last 100), 401, 403, 407, 451 and HTML 200 rows are written as failed (retryable), as the round-2 F2 rule intends. Outside a storm they are terminal (gone or decode_failed).
- The T2 process count printed by the test matched the PowerShell query itself; the T2 pass rests on the out-folder checks, not on that count.

## Round-4 fixes to the v2 files, 2026-12-21

Made after the round-3 review (verdict passed=false, one high finding). Only the v2 files changed; the live
v1 driver was not touched.

- F1 (high): while an orphan ingest container is waited for, the driver logs one line at the start and then
  every 5 minutes (`waited Ns` in the line). The supervisor's 20-minute hang check therefore no longer kills a
  healthy driver during that wait. Tested with a stubbed ssh and a stubbed sleep: lines at 0 s and 300 s,
  returns 0 when the container clears.
- F5 (medium): `-Stop` reads the driver pid candidates again after the supervisor has exited, so a driver
  started during the stop is found. The supervisor checks the stop file again just before it starts a driver.
- F8 (low): every numeric env setting is normalised to base 10 (`10#`), so `EBAY_COPY_MIN_FREE_GB=08` works.
  Non-numeric values of the timeout settings are not refused at start and fail at the first arithmetic use.
- F9 (low): a chunks folder with no `cNNNN.txt` files exits 2 from the supervisor, as the driver does.
- F12 (low): encoder exit 2 (usage or unreadable manifest) is not retried; the driver exits 2 and the
  supervisor stops for a person.

Not changed (owner decisions, still open): F2 local free-space check before each ship is off by default
(`EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP`); F3 an empty 200 body stays `failed`; F4 401, 403 without Retry-After,
451 and other 4xx are `gone` on first sight, so a single sporadic refusal is never retried. Also open and
low: F6 (stale-lock tomb not restored after a failed read), F7 (`doneFilesOk` treats any stat error as missing),
F10 (a hard kill counts as a crash), F11 (a legacy driver started during a v2 run is not detected), F13 (the
memory budget counts each body once; the real figure is about twice).

Stub tests re-run 2026-12-21: T3 (retries, ingest retry, verified done marker) pass; T8 (stop file, encoder
exits with reason stop-file) pass; T10 (dry run, status, missing folder exit 2, -Stop with keep-awake released)
pass; empty chunks folder exits 2; F1 unit test pass; dry-run with leading-zero env values exits 0.

## Current state (2026-12-22)

Result of the photo copy run for the three fashion stores (Artistic Haul, Primewardrobeusa, The Fashion Story):

- All 28 chunks (c0000 to c0027, 272,774 URLs) finished. The last driver line is "driver exit 0" at 2026-12-21 16:19:35 UTC.
- Uploaded: 272,753 URLs (9,999 in c0000, 10,000 in c0001 to c0026, 2,754 in c0027). Out of scope: 21 (1 in c0000, 20 in c0027). Failed: 0 in every chunk's encode and ingest.
- Each chunk's ingest was verified before its done marker was written. Run records in `ebay_image_copy_runs` are not all closed: `local-fashion` still shows `paused`, with `images_done` 272,953. That figure is about 200 above the uploads, which fits the known double-count on re-ingest. This is not verified.
- Server database status counts (`ebay_image_copies`, all runs): 350,813 done and 770 out_of_scope. This includes the earlier full, pilot and smoke runs, so it is not this job alone.

Cleanup done after the run:

- Server, `/home/ubuntu/copyjob/`: `copyjob.env`, `verify.cjs`, `export_urls.sql`, `progress.sql` and `inbox/` (which held the 200-URL test folder) were deleted. `copy-ebay-images.cjs` was kept.
- Local, `C:\copy-work`: deleted, about 12,300 files and 0.7 GB. Before deleting, four leftover round-3 stub servers (`fake-ebay.cjs`, started by the tests) were stopped. The chunk and ingest logs are gone. The results are kept only in the server database.
- Local, the v1 files `run-chunks.v1-retired.sh.txt` and `fetch-encode.cjs` were deleted. The `local` folder now holds `fetch-encode.v2.cjs`, `run-chunks.v2.sh` and `supervise-chunks.ps1`.

Still open:

- The owner decisions F2, F3 and F4 are unchanged (see the round notes above).
- Low items F6, F7, F10, F11 and F13 are unchanged.
- The server counter double-count on re-ingest (`images_done` in `copy-ebay-images.cjs`) is not fixed. It needs a server change and redeploy.
- Failed rows: none, so no retry was needed.
- Nothing is committed or pushed. The code and docs are uncommitted on `feat/ebay-image-copy`.
