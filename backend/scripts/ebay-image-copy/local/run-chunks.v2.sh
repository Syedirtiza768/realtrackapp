#!/usr/bin/env bash
# Hardened driver for the local eBay photo copy (Git Bash). It replaces run-chunks.sh.
# run-chunks.sh is superseded and must not run alongside this one.
#
# For each chunk file <work>/chunks/cNNNN.txt, in name order:
#   0. check    no old driver (run-chunks.sh) or old encoder (fetch-encode.cjs) works on this work
#               folder (supervise-chunks.ps1 -CheckLegacy). The chunk's unique URL count is taken.
#   1. encode   fetch-encode.v2.cjs writes WebP files and manifest.tsv into <work>/out/cNNNN/.
#               Accepted only when the finished event says stopped false, the manifest has the
#               header and no malformed or failed row, its rows equal the unique URLs less the
#               own-host URLs the encoder skips, no temp files are left, and the WebP count equals
#               5 x done rows. Up to 5 attempts; failed rows are fetched again on each attempt.
#               Before each attempt: free space check (see below).
#   2. ship     tar streams the folder over SSH to <inbox>/cNNNN.partial, killed after the ship limit:
#               SHIP_TIMEOUT_S, or the manifest's bytes at 512 KB/s when that is longer. The server
#               counts the WebP files and renames the folder to <inbox>/cNNNN only when the count equals
#               5 x done rows (a mismatch exits 9 before the rename). A failed ship removes the server
#               .partial folder. Up to 5 attempts. Before each attempt: server free space check. A
#               shipped chunk is recorded in state/cNNNN.shipped; a later run that finds the server folder
#               with the expected count skips the ship.
#   3. ingest   copy-ebay-images.cjs --ingest runs under docker run, killed after INGEST_TIMEOUT_S.
#               An ingest container of this chunk that is still running (left by an earlier driver) is
#               waited for, not counted as an attempt, and removed after INGEST_TIMEOUT_S. After any failed
#               attempt the driver removes the chunk's leftover container before the retry. Accepted only
#               when the finished event says stopped false, rows equal the manifest rows, uploaded equals
#               the done rows and failed is 0. Up to 5 attempts. Re-running an ingest rewrites the same S3 keys.
#   4. finish   <work>/state/cNNNN.done is written. Only then are the server inbox folder and the
#               local out folder removed.
#
# A chunk that fails stops the driver. Its local folder and server inbox are kept. Running the
# driver again resumes at the first chunk without a done marker.
#
# Stop: a file <work>/driver.stop asks the driver to stop. The driver checks it before each step and
# on each heartbeat tick during an encode. During an encode it creates out/cNNNN/encoder.stop, and the
# encoder drains and exits (its rows are kept). A ship or ingest in progress finishes its current ssh call:
# -Stop waits 300 s, then kills the recorded driver tree, which can end a running ship or ingest. The next
# run ships or ingests that chunk again (the ship replaces the server folder; the ingest rewrites the same
# S3 keys, so running it twice is safe). The driver exits 0 with a "driver.stop honoured" line and removes
# driver.stop. supervise-chunks.ps1 -Stop writes the file.
#
# Free space (MUST 1): before each encode attempt the driver requires at least EBAY_COPY_MIN_FREE_GB (default 12)
# free on the local drive that holds <work> and on the server root. Before each ship attempt it checks the
# server root. A local check before the ship is OFF by default (review F1): the encode before it has just used
# about 10 GB of the local drive, so a local check there would stop every chunk on a drive that the chunk
# itself filled. Set EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP=1 to make the ship check the local drive too, which is
# the literal MUST 1 wording. That is an owner decision (ops doc). Below the minimum, or when a value cannot be
# read, the driver logs one line and exits 8 (below the minimum) or 9 (the server could not be read over ssh)
# without starting the step. The encoder also drains (exit 8) when its out drive falls below 2 GB.
#
# Exit codes:
#    0  all chunks done, or driver.stop was honoured (the run stopped cleanly; see driver.log)
#    1  a chunk file is unreadable or has no URLs (see driver.log)
#    2  usage error, a work dir that is not an absolute drive path, EBAY_COPY_MIN_FREE_GB not a whole number,
#       or the chunks folder is missing or holds no cNNNN.txt chunk file (R3-B)
#    3  encode failed all attempts (the encoder exit code and its last fatal line are in driver.log)
#    4  ship failed all attempts
#    5  ingest failed all attempts
#    6  encode still has failed rows after all attempts; nothing is shipped (the local folder is kept)
#    7  the encoder stopped for a network outage on its last attempt
#    8  free space: below EBAY_COPY_MIN_FREE_GB before a step, or the encoder stopped for less than 2 GB
#    9  the server could not be reached (ssh) for a free-space check, an orphan-container check, or a
#       ship or ingest that could not start; nothing was started for that step (the supervisor restarts it)
#   11  the chunk was ingested and verified, but state/cNNNN.done could not be written after 5 tries;
#       the next run re-verifies the chunk (its ingest is idempotent) and does not ship it twice (R3-F)
#   12  the encoder stopped for a block storm (its exit 9) or the run-wide pause budget (its exit 10). Not
#       retried: a person must decide whether to wait, and the supervisor stops with the same code (R3-G)
#   75  another driver holds driver.lock.d, an old driver or encoder works on this work folder,
#       or an encoder holds encoder.lock.d
#
# Usage: run-chunks.v2.sh <work dir> [max-rps 1-50] [fetch-concurrency 1-64]
#   The work dir must be absolute: C:/copy-work, C:\copy-work or /c/copy-work.
#
# Test overrides. The live run uses none of these:
#   EBAY_COPY_SSH            command used instead of ssh for every remote call. It gets the remote
#                            command as its last argument, and the tar stream on stdin.
#   EBAY_COPY_ENCODER        encoder script (default fetch-encode.v2.cjs next to this file).
#   EBAY_COPY_NODE           node binary (default node).
#   EBAY_COPY_NODE_MODULES   NODE_PATH for sharp (default F:/apps/realtrackapp/backend/node_modules).
#   EBAY_COPY_IMAGE          ingest image (default realtrackapp-backend:p3s4-ce652323-20261220).
#   EBAY_COPY_DRY=1          print the plan for each chunk. Starts nothing, writes nothing.
#   EBAY_COPY_BACKOFF_SCALE  integer multiplier for the retry waits (default 1; 0 for tests).
#   EBAY_COPY_HEARTBEAT_S    seconds between heartbeat lines while a step runs (default 300).
#   EBAY_COPY_STALL_S        encoder log age, in seconds, reported as STALLED (default 600).
#   EBAY_COPY_SHIP_TIMEOUT_S    floor for the hard limit of one ship call (default 3600). The limit is raised
#                               to the chunk's manifest bytes at 512 KB/s when that is longer.
#   EBAY_COPY_INGEST_TIMEOUT_S  hard limit for one ingest call (default 7200). The ingest logs only
#                               start and finished events, so this limit is the hang check for it.
#   EBAY_COPY_ORPHAN_POLL_S     seconds between checks for an ingest container of the chunk that is still
#                               running (default 60). Tests use a small value.
#   EBAY_COPY_STRICT_HOSTKEY=1  require the server host key to be in ~/.ssh/known_hosts (default
#                               accept-new, which trusts the key on first use).
#   EBAY_COPY_MIN_FREE_GB    free space required before each encode (local drive and server root) and each
#                            ship (server root; plus the local drive when the next variable is 1). Default 12.
#                            Whole number, 0 to 100000. Tests set 0.
#   EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP=1
#                            also check the local drive before each ship (the literal MUST 1 wording). Default 0.
#                            Owner decision: with a 12 GB minimum on a drive that the encode has just filled, it
#                            stops the chunk before its ship (see the free space note above).

set -o pipefail
set -u

# The coreutils (dirname, mkdir, date, tee, tar, sha256sum, ssh, timeout) live in /usr/bin. A caller can
# start this driver with a PATH that lacks them (the supervisor's hidden start, or a bare shell), so the
# driver adds /usr/bin and /bin itself rather than trusting the caller's PATH.
case ":$PATH:" in
  *":/usr/bin:"*) ;;
  *) PATH="/usr/bin:/bin:$PATH" ;;
esac
export PATH

usage() {
  echo "usage: run-chunks.v2.sh <work dir> [max-rps 1-50] [fetch-concurrency 1-64]" >&2
  exit 2
}

is_int_in() {  # $1 value, $2 low, $3 high
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge "$2" ] && [ "$1" -le "$3" ]
}

[ "$#" -ge 1 ] || usage
WORK_IN="${1//\\//}"   # C:\copy-work becomes C:/copy-work
[ -n "$WORK_IN" ] || usage
RPS="${2:-10}"
FC="${3:-16}"
is_int_in "$RPS" 1 50 || usage
is_int_in "$FC" 1 64 || usage

# Windows programs (node, tar) need C:/ paths, so /c/copy-work becomes C:/copy-work.
case "$WORK_IN" in
  /[A-Za-z]/*) WORK="$(printf '%s' "${WORK_IN:1:1}" | tr 'a-z' 'A-Z'):/${WORK_IN:3}" ;;
  *) WORK="$WORK_IN" ;;
esac
WORK="${WORK%/}"
# A relative or drive-less work dir would write logs and state somewhere unintended. Only a drive-letter
# path is accepted after conversion: a POSIX path such as /data would be read as a drive-less path by node
# and tar, which would split the logs from the encoder's files (F21).
case "$WORK" in
  [A-Za-z]:/?*) ;;
  *)
    echo "refusing to start: the work dir must be an absolute drive path (C:/copy-work or /c/copy-work), got '$1'" >&2
    exit 2
    ;;
esac

MIN_FREE_GB="${EBAY_COPY_MIN_FREE_GB:-12}"
if ! is_int_in "$MIN_FREE_GB" 0 100000; then
  echo "refusing to start: EBAY_COPY_MIN_FREE_GB must be a whole number of GB, got '$MIN_FREE_GB'" >&2
  exit 2
fi
ORPHAN_POLL_S="${EBAY_COPY_ORPHAN_POLL_S:-60}"
if ! is_int_in "$ORPHAN_POLL_S" 1 86400; then
  echo "refusing to start: EBAY_COPY_ORPHAN_POLL_S must be a whole number of seconds, got '$ORPHAN_POLL_S'" >&2
  exit 2
fi

DRY="${EBAY_COPY_DRY:-0}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ENCODER="${EBAY_COPY_ENCODER:-$HERE/fetch-encode.v2.cjs}"
NODE_BIN="${EBAY_COPY_NODE:-node}"
NODE_MODULES="${EBAY_COPY_NODE_MODULES:-F:/apps/realtrackapp/backend/node_modules}"
IMAGE="${EBAY_COPY_IMAGE:-realtrackapp-backend:p3s4-ce652323-20261220}"
BACKOFF_SCALE="${EBAY_COPY_BACKOFF_SCALE:-1}"
HB_SECS="${EBAY_COPY_HEARTBEAT_S:-300}"
STALL_SECS="${EBAY_COPY_STALL_S:-600}"
SHIP_TIMEOUT_S="${EBAY_COPY_SHIP_TIMEOUT_S:-3600}"
INGEST_TIMEOUT_S="${EBAY_COPY_INGEST_TIMEOUT_S:-7200}"
# F8: values are decimal. A leading zero (EBAY_COPY_MIN_FREE_GB=08) would otherwise be read as octal in $(( ))
# and fail, so every numeric setting is normalised to base 10 here.
MIN_FREE_GB=$(( 10#$MIN_FREE_GB )); ORPHAN_POLL_S=$(( 10#$ORPHAN_POLL_S ))
HB_SECS=$(( 10#$HB_SECS )); STALL_SECS=$(( 10#$STALL_SECS ))
SHIP_TIMEOUT_S=$(( 10#$SHIP_TIMEOUT_S )); INGEST_TIMEOUT_S=$(( 10#$INGEST_TIMEOUT_S ))
ENCODE_ATTEMPTS=5
SHIP_ATTEMPTS=5
INGEST_ATTEMPTS=5
HB_TICK_S=5        # heartbeat subshell tick: stop requests and its own exit are seen within this
STOP_RC=10         # internal: driver.stop was honoured between steps (the driver exits 0)
FREE_RC=8          # free space check failed, or the encoder stopped for low space
NET_RC=9           # internal: the server could not be read for a free-space check (exit 9)
BLOCK_RC=12        # the encoder stopped for a block storm (its exit 9) or the pause budget (its exit 10): not retried (R3-G)
MARK_RC=11         # the done marker could not be written after 5 tries; the chunk was verified and ingested (R3-F)
SHIP_KB_PER_S=512  # the ship limit assumes at least this much upload speed (review F7)
REMOTE_INBOX="/home/ubuntu/copyjob/inbox"
REMOTE_JOB="/home/ubuntu/copyjob"
KEY="/c/Users/Irtaza Hassan/Downloads/artisticserver.pem"
HOST="ubuntu@ec2-34-196-184-100.compute-1.amazonaws.com"
HOSTKEY_MODE="accept-new"
if [ "${EBAY_COPY_STRICT_HOSTKEY:-0}" = "1" ]; then HOSTKEY_MODE="yes"; fi
if [ -n "${EBAY_COPY_SSH:-}" ]; then
  read -r -a SSH <<< "$EBAY_COPY_SSH"
else
  SSH=(ssh -i "$KEY" -o BatchMode=yes -o "StrictHostKeyChecking=$HOSTKEY_MODE" -o ServerAliveInterval=30 -o ServerAliveCountMax=6 -o ConnectTimeout=30 "$HOST")
fi
SUP_PS1="$HERE/supervise-chunks.ps1"
if command -v cygpath >/dev/null 2>&1; then SUP_PS1="$(cygpath -w "$SUP_PS1")"; fi

PIDFILE="$WORK/driver.pid"
LOCKDIR="$WORK/driver.lock.d"
DRIVER_STOP="$WORK/driver.stop"
LOCK_OWNED=0
OWNS_PIDFILE=0
CHILD=""
HB_PID=""
HB_SLEEP_FILE=""
ENC_ROWS=0
ENC_DONE=0
LAST_FIN=""
LAST_ENC_RC=0

ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }

log() {
  if [ "$DRY" = "1" ]; then
    echo "DRY [$(ts)] $*"
    return 0
  fi
  echo "[$(ts)] $*" | tee -a "$WORK/driver.log"
}

line_count() {
  if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi
}

# Windows PID of this process when running under Git Bash (matches Start-Process), else the bash PID.
self_pid() {
  if [ -r "/proc/$$/winpid" ]; then cat "/proc/$$/winpid"; else echo "$$"; fi
}

# Windows PID for an MSYS PID (the child of a native process started from Git Bash).
winpid_of() {
  if [ -r "/proc/$1/winpid" ]; then cat "/proc/$1/winpid"; else echo "$1"; fi
}

# True when the PID is running. Uses tasklist and matches the PID as its own column, so the check
# never reads an unrelated number in another column.
pid_alive() {
  local p="$1" out
  [ -n "$p" ] || return 1
  if command -v tasklist.exe >/dev/null 2>&1; then
    out="$(tasklist.exe //FI "PID eq $p" //NH 2>/dev/null | tr -d '\r')"
    case "$out" in
      *[[:space:]]"$p"[[:space:]]*) return 0 ;;
      *) return 1 ;;
    esac
  fi
  kill -0 "$p" 2>/dev/null
}

# True when the PID is a running v2 driver. A reused pid (an unrelated process) is not a driver.
driver_pid_live() {
  local p="$1" cl
  pid_alive "$p" || return 1
  if ! command -v powershell.exe >/dev/null 2>&1; then
    return 0   # cannot tell: assume it is the driver, so the start is refused
  fi
  cl="$(powershell.exe -NoProfile -NonInteractive -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=$p').CommandLine" 2>/dev/null | tr -d '\r')"
  case "$cl" in
    *run-chunks.v2.sh*) return 0 ;;
  esac
  return 1
}

stop_requested() {
  [ -f "$DRIVER_STOP" ]
}

# Sleeps for the retry wait in short steps, so a driver.stop ends the wait early.
backoff() {  # $1 = attempt that just failed, $2 = label
  local secs=$(( 30 * (1 << ($1 - 1)) )) waited=0
  [ "$secs" -gt 900 ] && secs=900
  secs=$(( secs * BACKOFF_SCALE ))
  if [ "$secs" -gt 0 ]; then
    log "$2: waiting ${secs}s before the next attempt"
    while [ "$waited" -lt "$secs" ]; do
      if stop_requested; then return 0; fi
      sleep 5 & wait $!
      waited=$(( waited + 5 ))
    done
  fi
  return 0
}

# Prints "missing", "paused <age>" or "age <age>", where <age> is the wall-clock seconds since the encoder
# log was last written (its file mtime). The encoder writes a heartbeat every 30 s even while it is paused,
# so an age that keeps growing means the encoder has stopped. The whole file is searched for the last
# heartbeat, so a long run of other lines cannot hide it.
encoder_state() {  # $1 encoder log
  local mtime now age last
  if [ ! -f "$1" ]; then echo "missing"; return 0; fi
  mtime="$(stat -c %Y "$1" 2>/dev/null)"
  case "$mtime" in ''|*[!0-9]*) echo "missing"; return 0 ;; esac
  now="$(date +%s)"
  age=$(( now - mtime ))
  last="$(grep '"event":"heartbeat"' "$1" 2>/dev/null | tail -n 1)"
  case "$last" in
    *'"paused":true'*) echo "paused $age"; return 0 ;;
  esac
  echo "age $age"
}

# Heartbeat lines keep driver.log moving during a step, so the supervisor can tell a working driver
# from a hung one. With an encoder log (encode step), a STALLED line is written once when the encoder log
# has not been written for STALL_SECS, and then the lines stop: the supervisor restarts the driver after
# 20 minutes of silence. A deliberate pause (throttle or network breaker) is reported as running, not
# stalled. Ship and ingest have no progress events; their hard timeouts bound a hang instead.
#
# The subshell ticks every HB_TICK_S seconds. Each tick it checks the driver. When the driver is gone (a hard
# kill), it stops the encoder with taskkill /T /F within one tick (T6; the rows already written are kept), and
# exits. It also checks driver.stop (when present, it creates out/cNNNN/encoder.stop once, so the encoder drains).
# Its sleep child is recorded in HB_SLEEP_FILE, so stop_heartbeat can remove that child too.
start_heartbeat() {  # $1 label, $2 encoder log (optional), $3 hard limit in seconds (optional),
                     # $4 encoder pid (optional), $5 encoder out folder (optional)
  [ "$DRY" = "1" ] && return 0
  local label="$1" probe="${2:-}" limit="${3:-}" enc="${4:-}" outdir="${5:-}" parent="$$"
  HB_SLEEP_FILE="$WORK/logs/heartbeat-sleep-$$.pid"
  (
    hb_sleep=""
    trap '[ -n "$hb_sleep" ] && kill "$hb_sleep" 2>/dev/null; exit 0' TERM INT HUP
    elapsed=0
    warned=0
    stop_sent=0
    while :; do
      sleep "$HB_TICK_S" & hb_sleep=$!
      printf '%s\n' "$hb_sleep" > "$HB_SLEEP_FILE" 2>/dev/null
      wait "$hb_sleep" 2>/dev/null
      hb_sleep=""
      if ! kill -0 "$parent" 2>/dev/null; then
        # The driver is gone (killed, not stopped cleanly). Without this, the encoder would run on until its own
        # 30 s parent check and then drain for up to a minute. It is stopped here, within one tick (T6). The rows it
        # has already written are kept; the next run resumes from the manifest.
        if [ -n "$enc" ]; then
          taskkill.exe //PID "$(winpid_of "$enc")" //T //F >/dev/null 2>&1 || kill -9 "$enc" 2>/dev/null
        fi
        exit 0
      fi
      if [ -n "$outdir" ] && [ "$stop_sent" = "0" ] && [ -f "$DRIVER_STOP" ]; then
        # The flag is set only when the write worked, so a failed write is retried on the next tick (F6).
        if : > "$outdir/encoder.stop" 2>/dev/null; then
          stop_sent=1
          log "$label: driver.stop found: asking the encoder to stop (it finishes in-flight URLs)"
        fi
      fi
      elapsed=$(( elapsed + HB_TICK_S ))
      [ "$elapsed" -ge "$HB_SECS" ] || continue
      elapsed=0
      if [ -z "$probe" ]; then
        log "$label: still running (no progress events from this step; hard limit ${limit}s)"
        continue
      fi
      st="$(encoder_state "$probe")"
      # A paused encoder is judged by its log age too (F4): the encoder writes a heartbeat every 30 s even
      # while it is paused, so an old log means it has stopped, paused or not.
      paused=""
      age=""
      case "$st" in
        paused*) paused=" (paused by a throttle or the network breaker)"; age="${st#paused }" ;;
        age*) age="${st#age }" ;;
      esac
      if [ -z "$age" ]; then
        log "$label: still running (encoder log not written yet)"
      elif [ "$age" -ge "$STALL_SECS" ] 2>/dev/null; then
        if [ "$warned" = "0" ]; then
          log "$label: STALLED, the encoder log has not been written for ${age}s${paused} (see $probe)"
          warned=1
        fi
      else
        warned=0
        log "$label: still running${paused} (encoder log written ${age}s ago)"
      fi
    done
  ) &
  HB_PID=$!
}

# Removes the heartbeat subshell and the sleep child it recorded. Safe to call when none is running.
stop_heartbeat() {
  if [ -n "$HB_PID" ]; then
    kill "$HB_PID" 2>/dev/null
    wait "$HB_PID" 2>/dev/null
    HB_PID=""
  fi
  if [ -n "$HB_SLEEP_FILE" ] && [ -f "$HB_SLEEP_FILE" ]; then
    local sp
    sp="$(head -n 1 "$HB_SLEEP_FILE" 2>/dev/null | tr -d '\r')"
    if [ -n "$sp" ]; then kill "$sp" 2>/dev/null; fi
    rm -f "$HB_SLEEP_FILE"
  fi
  return 0
}

# Seconds since the driver lock folder was last changed (0 when it cannot be read).
lock_age() {
  lock_age_of "$LOCKDIR"
}

# Removes a stale driver lock without a check-then-delete race (MUST 7, review F9). The lock folder is first
# renamed aside (one rename), then the record that was moved is checked. A complete record (pid and start both
# read) is stale when the caller has found its pid is not a running v2 driver. An incomplete record (either
# value empty: the holder crashed between its two writes, or has not written them yet) is stale only after
# 60 s in the tomb (R3-A). The values passed in are the ones read, empty included, so an incomplete record can
# be matched and removed. A lock that does not match was taken by another driver between the read and the
# rename: it is renamed back. The only window left is another process creating the lock in the instant between
# the two renames (ops doc).
remove_stale_lock() {  # $1 pid read, $2 start read (either may be empty: an incomplete record)
  local want_pid="$1" want_tok="$2" tomb got_pid got_tok age complete=0 kind=""
  tomb="$LOCKDIR.stale-$$-$RANDOM"
  if ! mv "$LOCKDIR" "$tomb" 2>/dev/null; then
    return 0   # it is already gone
  fi
  got_pid="$(head -n 1 "$tomb/pid" 2>/dev/null | tr -d '\r')"
  got_tok="$(head -n 1 "$tomb/start" 2>/dev/null | tr -d '\r')"
  age="$(lock_age_of "$tomb")"
  if [ -n "$want_pid" ] && [ -n "$want_tok" ]; then complete=1; fi
  if [ "$got_pid" = "$want_pid" ] && [ "$got_tok" = "$want_tok" ] && { [ "$complete" = "1" ] || [ "$age" -gt 60 ]; }; then
    if [ "$complete" = "1" ]; then kind="complete"; else kind="incomplete, ${age}s old"; fi
    log "removing stale driver lock (pid ${want_pid:-none}; record $kind)"
    rm -rf "$tomb"
    return 0
  fi
  if [ ! -e "$LOCKDIR" ] && mv "$tomb" "$LOCKDIR" 2>/dev/null; then
    log "driver lock of pid ${got_pid:-none} was put back (another driver took it, or it is still being written)"
  else
    log "driver lock of pid ${got_pid:-none} could not be put back; it is left in $tomb (check it by hand)"
  fi
  return 0
}

# Seconds since a given folder was last changed (0 when it cannot be read).
lock_age_of() {  # $1 folder
  local now m
  now="$(date +%s)"
  m="$(stat -c %Y "$1" 2>/dev/null)"
  case "$m" in ''|*[!0-9]*) echo 0; return 0 ;; esac
  echo $(( now - m ))
}

# Takes <work>/driver.lock.d with mkdir, which is atomic: one driver creates it, the others see it exist.
# The owner writes its pid and a start token into it, and driver.pid for the supervisor. A lock is stale
# when its pid is not a running v2 driver. It is removed only when the pid and token read before the
# check are still the ones in it, so a lock taken meanwhile is not removed (MUST 7).
acquire_pidfile() {
  local me started other_pid other_tok cur_pid cur_tok attempt
  me="$(self_pid)"
  # About 2 s per wait: 40 tries outlast the 60 s age that an incomplete record needs before it is stale (R3-A).
  for attempt in $(seq 1 40); do
    if mkdir "$LOCKDIR" 2>/dev/null; then
      started="$(date +%s).$$.$RANDOM"
      if ! { printf '%s\n' "$me" > "$LOCKDIR/pid" && printf '%s\n' "$started" > "$LOCKDIR/start"; }; then
        rm -rf "$LOCKDIR"
        log "could not write driver.lock.d"
        return 75
      fi
      if ! printf '%s\n' "$me" > "$PIDFILE"; then
        rm -rf "$LOCKDIR"
        log "could not write driver.pid"
        return 75
      fi
      LOCK_OWNED=1
      OWNS_PIDFILE=1
      return 0
    fi
    other_pid="$(head -n 1 "$LOCKDIR/pid" 2>/dev/null | tr -d '\r')"
    other_tok="$(head -n 1 "$LOCKDIR/start" 2>/dev/null | tr -d '\r')"
    if [ -z "$other_pid" ] || [ -z "$other_tok" ]; then
      # Either the holder is between its mkdir and its writes, or it crashed in that gap (a pid without a start
      # value counts too, R3-A). An incomplete record older than 60 s is stale (F10); younger than that, wait.
      # The values as read are passed on, so remove_stale_lock matches the record it moved.
      if [ "$(lock_age)" -gt 60 ]; then
        remove_stale_lock "$other_pid" "$other_tok"
      else
        sleep 2
      fi
      continue
    fi
    if driver_pid_live "$other_pid"; then
      log "refusing to start: driver pid $other_pid is running (driver.lock.d)"
      return 75
    fi
    remove_stale_lock "$other_pid" "$other_tok"
  done
  log "could not take driver.lock.d after 40 tries: its record is incomplete or held (check $LOCKDIR; remove it by hand only if no driver is running)"
  return 75
}

# Refuses to run beside an old driver (run-chunks.sh) or an old encoder (fetch-encode.cjs) on this work
# folder. The check is the supervisor's, so both use the same rule. Returns 75 when it cannot check.
legacy_check() {
  local out rc
  if ! command -v powershell.exe >/dev/null 2>&1; then
    log "refusing to start: powershell.exe is not available to check for old drivers"
    return 75
  fi
  out="$(powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$SUP_PS1" -Work "$WORK" -CheckLegacy 2>/dev/null)"
  rc=$?
  out="${out//$'\r'/}"
  case "$rc" in
    0) return 0 ;;
    3)
      log "refusing to start: an old driver or encoder works on this work folder: ${out//$'\n'/; }"
      return 75
      ;;
    *)
      log "refusing to start: the old-driver check failed (exit $rc)"
      return 75
      ;;
  esac
}

cleanup() {
  local rc=$?
  stop_heartbeat
  if [ -n "$CHILD" ]; then
    local wpid i
    wpid="$(winpid_of "$CHILD")"
    if pid_alive "$wpid"; then
      [ "$DRY" = "1" ] || log "stopping encoder pid $CHILD (winpid $wpid); it finishes in-flight URLs for up to 60 s"
      kill "$CHILD" 2>/dev/null
      for i in $(seq 1 75); do
        pid_alive "$wpid" || break
        sleep 1
      done
      if pid_alive "$wpid"; then
        [ "$DRY" = "1" ] || log "encoder winpid $wpid did not stop after the close request; killing its tree"
        taskkill.exe //PID "$wpid" //T //F >/dev/null 2>&1 || kill -9 "$CHILD" 2>/dev/null
      fi
    fi
  fi
  if [ "$DRY" != "1" ] && [ "$LOCK_OWNED" = "1" ] && [ "$(head -n 1 "$LOCKDIR/pid" 2>/dev/null | tr -d '\r')" = "$(self_pid)" ]; then
    rm -rf "$LOCKDIR"
  fi
  if [ "$DRY" != "1" ] && [ "$OWNS_PIDFILE" = "1" ] && [ "$(head -n 1 "$PIDFILE" 2>/dev/null | tr -d '\r')" = "$(self_pid)" ]; then
    rm -f "$PIDFILE"
  fi
  # Written only when the work folder exists: a refused start (a mistyped work dir) must not create one.
  if [ "$DRY" != "1" ] && [ -d "$WORK" ]; then log "driver exit $rc"; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

# Prints the number of distinct non-empty URL lines in a chunk file. The encoder uses the same rule.
unique_urls() {  # $1 chunk file
  tr -d '\r' < "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | awk 'NF && !seen[$0]++' | wc -l | tr -d ' '
}

# Prints: rows done bad header_ok failed. Rows are data lines after the header.
manifest_stats() {
  awk -F'\t' '
    NR == 1 { hdr = ($0 == "digest\tstatus\turl\thost\twidth\theight\tcanonical_bytes\tthumb_bytes\tsm_bytes\tmedium_bytes\tlg_bytes\tdominant_color\thttp_status\terror"); next }
    NF == 0 { next }
    { rows++; if (NF != 14) bad++; if ($2 == "done") done++; if ($2 == "failed") failed++ }
    END { printf "%d %d %d %d %d\n", rows + 0, done + 0, bad + 0, hdr + 0, failed + 0 }
  ' "$1" 2>/dev/null
}

# Checks the encoder's finished event, the manifest and the out folder. Sets ENC_ROWS and ENC_DONE.
# Returns 0 when the chunk is complete, 1 when the encode must run again.
verify_encode() {  # $1 name, $2 out dir, $3 encoder log, $4 start line, $5 unique URLs in the chunk
  local name="$1" out="$2" logf="$3" start="$4" expect="$5" fin stats rows ndone bad hdr failed files tmpn skipped want
  fin="$(tail -n +"$((start + 1))" "$logf" | grep '"event":"finished"' | tail -n 1)"
  if [ -z "$fin" ]; then
    log "$name: encoder wrote no finished event (see $logf)"
    return 1
  fi
  case "$fin" in
    *'"stopped":false'*) ;;
    *) log "$name: encoder finished but was stopped (see $logf)"; return 1 ;;
  esac
  skipped="$(printf '%s' "$fin" | grep -o '"skipped_own":[0-9]*' | head -n 1 | cut -d: -f2)"
  stats="$(manifest_stats "$out/manifest.tsv")"
  read -r rows ndone bad hdr failed <<< "$stats"
  if [ "$hdr" != "1" ] || [ "$bad" != "0" ]; then
    log "$name: manifest is malformed (header ok: ${hdr:-no}, bad rows: ${bad:-unknown})"
    return 1
  fi
  want=$(( expect - ${skipped:-0} ))
  if [ "$rows" != "$want" ]; then
    log "$name: manifest has $rows rows, expected $want ($expect unique URLs less ${skipped:-0} own-host URLs skipped); the chunk is not complete"
    return 1
  fi
  if [ "$failed" != "0" ]; then
    log "$name: $failed manifest rows failed (retryable); the encoder runs again for them. The chunk is not shipped"
    return 1
  fi
  files="$(ls -1 "$out/catalog-images/ebay-copy" 2>/dev/null | grep -c '\.webp$')"
  tmpn="$(ls -1 "$out/catalog-images/ebay-copy" 2>/dev/null | grep -c '\.tmp-')"
  if [ "$tmpn" != "0" ]; then
    log "$name: $tmpn temp files are left in the out folder"
    return 1
  fi
  if [ "$files" != "$((ndone * 5))" ]; then
    log "$name: $files WebP files, expected $((ndone * 5)) for $ndone done rows"
    return 1
  fi
  ENC_ROWS="$rows"
  ENC_DONE="$ndone"
  rm -rf "$out/encoder.lock.d"
  log "$name: encoded: $rows manifest rows, $ndone done, $failed failed, $files WebP files"
  return 0
}

# Free space before a step (MUST 1). Called with "local" before an encode: the drive that holds the work folder
# (df -Pk reports KB) and the server root. Called with "server" before a ship: the server root only (see the
# header for why). Returns 0 when every checked value is at least MIN_FREE_GB; FREE_RC (8) when a local value
# is below it or cannot be read, or the server value is below it; NET_RC (9) when the server value cannot be
# read over ssh. The single driver.log line says which.
space_check() {  # $1 label, $2 "local" or "server"
  local min_kb local_kb server_kb
  min_kb=$(( MIN_FREE_GB * 1048576 ))
  local_kb=""
  if [ "$2" = "local" ]; then
    local_kb="$(df -Pk "$WORK" 2>/dev/null | awk 'NR==2 {print $4}')"
    case "$local_kb" in
      ''|*[!0-9]*)
        log "$1: refusing to start: cannot read the free space of the drive that holds $WORK"
        return "$FREE_RC"
        ;;
    esac
    if [ "$local_kb" -lt "$min_kb" ]; then
      log "$1: refusing to start: local free space is $(( local_kb / 1024 )) MB on the drive of $WORK, below the minimum of $MIN_FREE_GB GB (EBAY_COPY_MIN_FREE_GB)"
      return "$FREE_RC"
    fi
  fi
  server_kb="$(timeout -k 10 120 "${SSH[@]}" "df -Pk / | awk 'NR==2 {print \$4}'" < /dev/null 2>/dev/null)"
  case "$server_kb" in
    ''|*[!0-9]*)
      log "$1: the server could not be read for its free space (ssh); nothing is started, run again when it is reachable"
      return "$NET_RC"
      ;;
  esac
  if [ "$server_kb" -lt "$min_kb" ]; then
    log "$1: refusing to start: server root free space is $(( server_kb / 1024 )) MB, below the minimum of $MIN_FREE_GB GB (EBAY_COPY_MIN_FREE_GB)"
    return "$FREE_RC"
  fi
  if [ "$2" = "local" ]; then
    log "$1: free space ok: local $(( local_kb / 1024 )) MB, server root $(( server_kb / 1024 )) MB (minimum $MIN_FREE_GB GB)"
  else
    log "$1: free space ok: server root $(( server_kb / 1024 )) MB (minimum $MIN_FREE_GB GB)"
  fi
  return 0
}

# Runs the encoder until the chunk verifies. Returns 0 (done), 3 (attempts used up), 6 (failed rows
# remain), 7 (network outage on the last attempt), 8 (free space), STOP_RC (driver.stop) or 75 (encoder
# lock held by another encoder).
run_encode() {  # $1 name, $2 chunk file, $3 out dir, $4 unique URLs in the chunk
  local name="$1" chunk="$2" out="$3" expect="$4" logf="$WORK/logs/encode-$1.log" attempt rc start stats failed
  local waited why
  LAST_ENC_RC=0
  for attempt in $(seq 1 "$ENCODE_ATTEMPTS"); do
    if stop_requested; then
      log "$name: driver.stop found: the encode is not started"
      return "$STOP_RC"
    fi
    space_check "$name encode" local
    rc=$?
    if [ "$rc" != "0" ]; then
      return "$rc"
    fi
    log "$name: encode attempt $attempt of $ENCODE_ATTEMPTS (max-rps $RPS, fetch-concurrency $FC)"
    start="$(line_count "$logf")"
    rm -f "$out/encoder.stop"
    NODE_PATH="$NODE_MODULES" UV_THREADPOOL_SIZE=16 "$NODE_BIN" "$ENCODER" \
      --input "$chunk" --out "$out" --max-rps "$RPS" --fetch-concurrency "$FC" --threads 2 \
      --parent-pid "$(self_pid)" >> "$logf" 2>&1 < /dev/null &
    CHILD=$!
    start_heartbeat "$name encode" "$logf" "" "$CHILD" "$out"
    wait "$CHILD"
    rc=$?
    CHILD=""
    stop_heartbeat
    rm -f "$out/encoder.stop"
    LAST_ENC_RC=$rc
    if [ "$rc" = "0" ] && verify_encode "$name" "$out" "$logf" "$start" "$expect"; then
      return 0
    fi
    if [ "$rc" = "8" ]; then
      log "$name: the encoder stopped for low free space (under 2 GB on the out drive)"
      return "$FREE_RC"
    fi
    if [ "$rc" = "130" ] && stop_requested; then
      log "$name: the encoder stopped after driver.stop; the chunk is not complete and the next run resumes it"
      return "$STOP_RC"
    fi
    log "$name: encode attempt $attempt failed (encoder exit $rc)"
    # The encoder's own reason (its fatal or exit line) goes into driver.log, not only the encode log (F19).
    why="$(tail -n +"$((start + 1))" "$logf" 2>/dev/null | grep -E '"event":"(fatal|exit)"' | tail -n 1 | cut -c1-300)"
    if [ -n "$why" ]; then log "$name: encoder said: $why"; fi
    if [ "$rc" = "9" ] || [ "$rc" = "10" ]; then
      # R3-G: a block storm (9) or the run-wide pause budget (10) means the source is refusing requests. Retrying
      # now would keep asking it, so the chunk stops here and a person decides (exit 12). The rows written so far
      # are kept; the next run resumes them.
      log "$name: the encoder stopped for a block storm (exit $rc): not retried; the chunk is not complete (exit 12). Decide when to resume"
      return "$BLOCK_RC"
    fi
    if [ "$rc" = "2" ]; then
      # F12: exit 2 is a usage or unreadable-manifest error. Retrying cannot fix it, so the driver stops here with
      # exit 2 (needs a person) and the supervisor does not restart it.
      log "$name: the encoder reported a usage or manifest error (exit 2): not retried. Fix the cause (see the encoder line above) and run again"
      return 2
    fi
    if [ "$rc" = "4" ]; then
      # R3-F2: a live or draining encoder holds encoder.lock.d. Wait up to 150 s for it to clear (a drain
      # takes about a minute), then give up with 75. The next attempt is not counted as a backoff.
      log "$name: encoder.lock.d is held by another encoder; waiting up to 150 s for it to clear"
      waited=0
      while [ -d "$out/encoder.lock.d" ] && [ "$waited" -lt 150 ]; do
        if stop_requested; then return "$STOP_RC"; fi
        sleep 5 & wait $!
        waited=$(( waited + 5 ))
      done
      if [ -d "$out/encoder.lock.d" ]; then
        log "$name: encoder.lock.d is still held after 150 s; not retrying"
        return 75
      fi
      log "$name: encoder.lock.d cleared after ${waited}s"
    elif [ "$attempt" -lt "$ENCODE_ATTEMPTS" ]; then
      backoff "$attempt" "$name encode"
    fi
  done
  stats="$(manifest_stats "$out/manifest.tsv")"
  failed="$(printf '%s' "$stats" | cut -d' ' -f5)"
  if [ "${failed:-0}" -gt 0 ] 2>/dev/null; then
    log "$name: refusing to ship: $failed manifest rows still failed after $ENCODE_ATTEMPTS encode attempts (retryable; the local folder is kept)"
    return 6
  fi
  if [ "$LAST_ENC_RC" = "7" ]; then return 7; fi
  return 3
}

# Removes the server .partial folder of a failed ship (never the promoted folder). SHOULD 13.
remove_partial() {  # $1 name, $2 log file
  timeout -k 10 120 "${SSH[@]}" "rm -rf $REMOTE_INBOX/$1.partial" < /dev/null >> "$2" 2>&1
  return 0
}

# Waits while an ingest container of this chunk runs on the server (F8). Such a container is a leftover of an
# earlier driver whose ssh session ended; its ingest may still be writing to the inbox folder, so a ship or a new
# ingest must not start beside it. The wait is not counted as an attempt. After INGEST_TIMEOUT_S the container
# is removed. Returns 0 when none runs, 1 when the server cannot be reached, 2 when driver.stop
# arrived during the wait.
wait_orphan_ingest() {  # $1 name, $2 log file
  local name="$1" logf="$2" waited=0 last_log=0 busy rc
  while :; do
    busy="$(timeout -k 10 120 "${SSH[@]}" "docker ps -q --filter 'name=^ebay-image-ingest-${name}\$'" < /dev/null 2>>"$logf")"
    rc=$?
    if [ "$rc" != "0" ]; then
      log "$name: server not reachable (ssh exit $rc)"
      return 1
    fi
    if [ -z "$busy" ]; then
      return 0
    fi
    # F1: one line at the start and then every 5 minutes, so the supervisor's 20-minute hang check sees progress.
    if [ "$waited" -eq 0 ] || [ $(( waited - last_log )) -ge 300 ]; then
      log "$name: an ingest container for this chunk is still running on the server (left by an earlier driver); waiting for it to end (not counted as an attempt, waited ${waited}s)"
      last_log=$waited
    fi
    if [ "$waited" -ge "$INGEST_TIMEOUT_S" ]; then
      log "$name: the ingest container is still running after ${INGEST_TIMEOUT_S}s; removing it"
      remove_remote_ingest "$name" "$logf"
      return 0
    fi
    if stop_requested; then
      return 2
    fi
    sleep "$ORPHAN_POLL_S" & wait $!
    waited=$(( waited + ORPHAN_POLL_S ))
  done
}

# Read-only check, used before a ship is skipped: 0 when the server folder of the chunk holds exactly the
# expected WebP count (the ship's promotion means the folder is complete).
remote_webp_count_is() {  # $1 name, $2 expected count, $3 log file
  local out rc
  out="$(timeout -k 10 120 "${SSH[@]}" "n=\$(ls -1 $REMOTE_INBOX/$1/catalog-images/ebay-copy 2>/dev/null | grep -c '\\.webp\$'); echo WEBP=\$n" < /dev/null 2>>"$3")"
  rc=$?
  [ "$rc" = "0" ] && [ "$(printf '%s\n' "$out" | grep -o 'WEBP=[0-9]*' | tail -n 1 | cut -d= -f2)" = "$2" ]
}

# Prints the KB of the five WebP files of the done rows (manifest columns 7 to 11, bytes).
manifest_bytes_kb() {  # $1 manifest
  awk -F'\t' 'NR>1 && $2=="done" { for (i = 7; i <= 11; i++) s += $i } END { printf "%d\n", s / 1024 }' "$1" 2>/dev/null
}

# MUST 6. After a failed ingest, looks for the server container of the chunk (running or exited) and
# removes it before any retry. The ssh session ending does not necessarily stop the container, so this
# is checked for, never assumed.
remove_remote_ingest() {  # $1 name, $2 log file
  local ids rc
  ids="$(timeout -k 10 120 "${SSH[@]}" "docker ps -aq --filter 'name=^ebay-image-ingest-${1}\$'" < /dev/null 2>>"$2")"
  rc=$?
  if [ "$rc" != "0" ]; then
    log "$1: could not check the server for an ingest container (ssh exit $rc)"
    return 1
  fi
  if [ -z "$ids" ]; then
    return 0
  fi
  log "$1: removing the ingest container left on the server (ebay-image-ingest-$1)"
  timeout -k 10 120 "${SSH[@]}" "docker rm -f ebay-image-ingest-${1} >/dev/null 2>&1; true" < /dev/null >> "$2" 2>&1
  return 0
}

# MUST 5. Streams the out folder to the server. The remote command counts the WebP files and renames the
# .partial folder into place only when the count equals the expected 5 x done rows. A mismatch exits 9
# before the rename.
run_ship() {  # $1 name, $2 out dir, $3 expected WebP count
  local name="$1" out="$2" expect="$3" logf="$WORK/logs/ship-$1.log" attempt rc start got tail_out lines promoted remote
  local limit kb scaled t0 secs wrc
  # The ship limit is the floor SHIP_TIMEOUT_S, raised for a large chunk so that a slow uplink is not killed
  # on every attempt: at least SHIP_KB_PER_S of upload is assumed (review F7).
  kb="$(manifest_bytes_kb "$out/manifest.tsv")"
  case "$kb" in ''|*[!0-9]*) kb=0 ;; esac
  limit="$SHIP_TIMEOUT_S"
  scaled=$(( kb / SHIP_KB_PER_S ))
  if [ "$scaled" -gt "$limit" ]; then limit="$scaled"; fi
  log "$name: ship limit ${limit}s (floor ${SHIP_TIMEOUT_S}s; $kb KB at ${SHIP_KB_PER_S} KB/s)"
  remote="d=$REMOTE_INBOX; p=\$d/$name.partial; rm -rf \"\$p\" && mkdir -p \"\$p\" && tar -xf - -C \"\$p\" && test -f \"\$p/manifest.tsv\" && n=\$(ls -1 \"\$p/catalog-images/ebay-copy\" 2>/dev/null | grep -c '\\.webp\$'); echo \"SHIPPED webp=\$n\"; if [ \"\$n\" = \"$expect\" ]; then rm -rf \"\$d/$name\" && mv \"\$p\" \"\$d/$name\" && echo PROMOTED; else echo \"COUNT MISMATCH: expected $expect, got \$n\" >&2; exit 9; fi"
  for attempt in $(seq 1 "$SHIP_ATTEMPTS"); do
    if stop_requested; then
      log "$name: driver.stop found: the ship is not started again"
      return "$STOP_RC"
    fi
    # The server root is always checked. The local drive is checked only with EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP=1
    # (the literal MUST 1 wording; off by default, see the header and the ops doc).
    ship_scope="server"
    if [ "${EBAY_COPY_CHECK_LOCAL_BEFORE_SHIP:-0}" = "1" ]; then ship_scope="local"; fi
    space_check "$name ship" "$ship_scope"
    rc=$?
    if [ "$rc" != "0" ]; then
      return "$rc"
    fi
    log "$name: ship attempt $attempt of $SHIP_ATTEMPTS"
    wait_orphan_ingest "$name" "$logf"
    wrc=$?
    if [ "$wrc" = "2" ]; then
      log "$name: driver.stop found while waiting for an ingest container: the ship is not started"
      return "$STOP_RC"
    fi
    if [ "$wrc" = "1" ]; then
      # R3-H: the server could not be read, so no ship was attempted and no attempt is used up.
      log "$name: the ship is not started: the server could not be checked for an ingest container (ssh)"
      return "$NET_RC"
    fi
    if [ "$wrc" = "0" ]; then
      start="$(line_count "$logf")"
      start_heartbeat "$name ship" "" "$limit"
      t0="$(date +%s)"
      { tar --exclude='manifest.tsv.bak-*' --exclude='manifest.tsv.tmp-*' --exclude='encoder.lock.d' --exclude='encoder.stop' --exclude='inflight' \
          -cf - -C "$out" . | timeout -k 30 "$limit" "${SSH[@]}" "$remote"; } >> "$logf" 2>&1
      rc=$?
      secs=$(( $(date +%s) - t0 ))
      stop_heartbeat
      if [ "$rc" = "124" ] || [ "$rc" = "137" ]; then
        log "$name: ship killed after ${limit}s (timeout)"
      fi
      tail_out="$(tail -n +"$((start + 1))" "$logf")"
      lines=$'\n'"$tail_out"$'\n'
      got="$(printf '%s\n' "$tail_out" | grep -o 'SHIPPED webp=[0-9]*' | tail -n 1 | cut -d= -f2)"
      promoted=0
      case "$lines" in
        *$'\n'PROMOTED$'\n'*) promoted=1 ;;
      esac
      if [ "$rc" = "0" ] && [ "$got" = "$expect" ] && [ "$promoted" = "1" ]; then
        # Recorded so that a run stopped before the ingest does not ship the chunk again (F20).
        printf '%s\n' "$expect" > "$WORK/state/$name.shipped" 2>/dev/null || true
        log "$name: shipped $got WebP files to $REMOTE_INBOX/$name: $kb KB in ${secs}s (about $(( kb / (secs > 0 ? secs : 1) )) KB/s)"
        return 0
      fi
      log "$name: ship attempt $attempt failed (exit $rc; server reported ${got:-nothing}, expected $expect)"
      remove_partial "$name" "$logf"
    fi
    if [ "$attempt" -lt "$SHIP_ATTEMPTS" ]; then backoff "$attempt" "$name ship"; fi
  done
  return 1
}

# Checks the ingest's finished event. The ingest is accepted only when everything matches.
verify_ingest() {  # $1 name, $2 log file, $3 start line, $4 want uploaded, $5 want rows
  local name="$1" logf="$2" start="$3" want_done="$4" want_rows="$5" fin rows uploaded failed
  fin="$(tail -n +"$((start + 1))" "$logf" | grep '"event":"finished"' | tail -n 1)"
  if [ -z "$fin" ]; then
    log "$name: ingest wrote no finished event (see $logf)"
    return 1
  fi
  case "$fin" in
    *'"stopped":false'*) ;;
    *) log "$name: ingest stopped before it finished"; return 1 ;;
  esac
  rows="$(printf '%s' "$fin" | grep -o '"rows":[0-9]*' | head -n 1 | cut -d: -f2)"
  uploaded="$(printf '%s' "$fin" | grep -o '"uploaded":[0-9]*' | head -n 1 | cut -d: -f2)"
  failed="$(printf '%s' "$fin" | grep -o '"failed":[0-9]*' | head -n 1 | cut -d: -f2)"
  if [ "$rows" != "$want_rows" ] || [ "$uploaded" != "$want_done" ] || [ "$failed" != "0" ]; then
    log "$name: ingest reported rows ${rows:-none}, uploaded ${uploaded:-none}, failed ${failed:-none}; expected rows $want_rows, uploaded $want_done, failed 0"
    return 1
  fi
  LAST_FIN="$fin"
  log "$name: ingest verified: rows $rows, uploaded $uploaded, failed $failed"
  return 0
}

run_ingest() {  # $1 name, $2 done rows, $3 manifest rows
  local name="$1" want_done="$2" want_rows="$3" logf="$WORK/logs/ingest-$1.log" attempt rc start wrc
  for attempt in $(seq 1 "$INGEST_ATTEMPTS"); do
    if stop_requested; then
      log "$name: driver.stop found: the ingest is not started again"
      return "$STOP_RC"
    fi
    wait_orphan_ingest "$name" "$logf"
    wrc=$?
    if [ "$wrc" = "2" ]; then
      log "$name: driver.stop found while waiting for an ingest container: the ingest is not started"
      return "$STOP_RC"
    fi
    if [ "$wrc" = "1" ]; then
      # R3-H: no ingest was started and no attempt is used up; the next run resumes from the verified ship.
      log "$name: the ingest is not started: the server could not be checked for an ingest container (ssh)"
      return "$NET_RC"
    fi
    log "$name: ingest attempt $attempt of $INGEST_ATTEMPTS"
    if [ "$wrc" = "0" ]; then
      start="$(line_count "$logf")"
      start_heartbeat "$name ingest" "" "$INGEST_TIMEOUT_S"
      timeout -k 60 "$INGEST_TIMEOUT_S" "${SSH[@]}" "docker run --rm --name ebay-image-ingest-$name --network realtrackapp_default --memory 768m --cpus 2 --env-file /home/ubuntu/copyjob/copyjob.env -e NODE_PATH=/app/node_modules -e UV_THREADPOOL_SIZE=4 -v /home/ubuntu/copyjob:/job:ro --entrypoint node $IMAGE /job/copy-ebay-images.cjs --run-id local-fashion --ingest /job/inbox/$name" \
        < /dev/null >> "$logf" 2>&1
      rc=$?
      stop_heartbeat
      if [ "$rc" = "124" ] || [ "$rc" = "137" ]; then
        log "$name: ingest killed after ${INGEST_TIMEOUT_S}s (timeout)"
      fi
      if [ "$rc" = "0" ] && verify_ingest "$name" "$logf" "$start" "$want_done" "$want_rows"; then
        return 0
      fi
      log "$name: ingest attempt $attempt failed (ssh exit $rc)"
      remove_remote_ingest "$name" "$logf"
    fi
    if [ "$attempt" -lt "$INGEST_ATTEMPTS" ]; then backoff "$attempt" "$name ingest"; fi
  done
  return 1
}

# Records the step a chunk is in, so a failed run shows where it stopped (state/cNNNN.status).
set_status() {  # $1 name, $2 text (empty clears the file)
  [ "$DRY" = "1" ] && return 0
  if [ -z "$2" ]; then
    rm -f "$WORK/state/$1.status"
    return 0
  fi
  printf '%s %s\n' "$(ts)" "$2" > "$WORK/state/$1.status" 2>/dev/null || true
}

# Logs the server script hash and the ingest image id. Read-only, and it never stops a chunk.
log_provenance() {  # $1 name
  local info rc
  info="$(timeout -k 5 60 "${SSH[@]}" "sha256sum $REMOTE_JOB/copy-ebay-images.cjs 2>/dev/null | cut -c1-12; docker image inspect -f '{{.Id}}' $IMAGE 2>/dev/null | cut -c8-19" < /dev/null 2>/dev/null)"
  rc=$?
  if [ "$rc" = "0" ] && [ -n "$info" ]; then
    log "$1: server provenance (script sha256 12, image id 12): ${info//$'\n'/ }"
  else
    log "$1: server provenance unavailable (ssh exit $rc)"
  fi
  return 0
}

finish_chunk() {  # $1 name, $2 out dir
  local name="$1" out="$2" marker="$WORK/state/$1.done" tries=0 body
  body="done $(ts)"$'\n'"$(printf '%s' "$LAST_FIN" | cut -c1-400)"
  # R3-F: a transient write failure (a lock held by another program, a full disk for a moment) is retried with a
  # growing wait. Giving up returns MARK_RC (11): the chunk was verified and ingested, and the next run re-verifies
  # it. Its ingest rewrites the same S3 keys, so that is safe, and the server inbox is kept until the marker exists.
  while :; do
    if printf '%s\n' "$body" > "$marker.tmp" 2>/dev/null && mv -f "$marker.tmp" "$marker" 2>/dev/null; then
      break
    fi
    tries=$(( tries + 1 ))
    if [ "$tries" -ge 5 ]; then
      log "$name: could not write $marker after 5 tries; the chunk was verified and ingested, and the next run re-verifies it (exit 11)"
      return 1
    fi
    log "$name: could not write the done marker (try $tries of 5); retrying in $(( tries * 2 ))s"
    sleep $(( tries * 2 )) & wait $!
  done
  log "$name: marked done"
  set_status "$name" ""
  rm -f "$WORK/state/$name.shipped"
  if ! timeout -k 10 120 "${SSH[@]}" "rm -rf $REMOTE_INBOX/$name" < /dev/null >> "$WORK/logs/ship-$name.log" 2>&1; then
    log "$name: could not delete $REMOTE_INBOX/$name on the server (remove by hand)"
  fi
  if ! rm -rf "$out"; then
    log "$name: could not delete the local folder $out (remove by hand)"
  fi
  return 0
}

process_chunk() {  # $1 name, $2 chunk file
  local name="$1" chunk="$2" out="$WORK/out/$1" expect rc
  if [ "$DRY" = "1" ]; then
    expect="$(unique_urls "$chunk")"
    log "$name: plan: $expect unique URLs; encode $chunk -> $out (max-rps $RPS, fetch-concurrency $FC, up to $ENCODE_ATTEMPTS attempts)"
    log "$name: plan: verify rows = URLs less own-host URLs, no failed rows, WebP count = 5 x done rows"
    log "$name: plan: free space of at least $MIN_FREE_GB GB checked before each encode (local drive and server root) and each ship (server root)"
    log "$name: plan: ship -> $REMOTE_INBOX/$name.partial (limit ${SHIP_TIMEOUT_S}s), server counts the WebP files, then rename"
    log "$name: plan: ingest with image $IMAGE, run id local-fashion (limit ${INGEST_TIMEOUT_S}s); accept only uploaded = done rows and failed 0"
    log "$name: plan: then write state/$name.done and remove the inbox folder and $out"
    return 0
  fi
  expect="$(unique_urls "$chunk")"
  if [ ! -r "$chunk" ] || [ "${expect:-0}" -eq 0 ] 2>/dev/null; then
    log "$name: the chunk file is unreadable or has no URLs; nothing is copied for it"
    return 1
  fi
  log "$name: $expect unique URLs"
  log_provenance "$name"
  set_status "$name" "encode"
  run_encode "$name" "$chunk" "$out" "$expect"
  rc=$?
  if [ "$rc" = "$STOP_RC" ]; then
    set_status "$name" "encode stopped by driver.stop"
    return "$STOP_RC"
  fi
  if [ "$rc" = "$BLOCK_RC" ]; then
    set_status "$name" "encode stopped: block storm or pause budget (exit 12)"
    return "$BLOCK_RC"
  fi
  if [ "$rc" != "0" ]; then
    set_status "$name" "encode stopped (exit $rc)"
    return "$rc"
  fi
  if stop_requested; then
    log "$name: driver.stop found after the encode: the chunk is encoded and is not shipped in this run"
    set_status "$name" "encoded; stopped before ship"
    return "$STOP_RC"
  fi
  set_status "$name" "ship"
  if [ "$(cat "$WORK/state/$name.shipped" 2>/dev/null | tr -d '\r')" = "$((ENC_DONE * 5))" ] \
     && remote_webp_count_is "$name" "$((ENC_DONE * 5))" "$WORK/logs/ship-$name.log"; then
    # An earlier run shipped this chunk and stopped before the ingest; the server folder is complete (F20).
    log "$name: already shipped by an earlier run (the server folder holds $((ENC_DONE * 5)) WebP files); not shipped again"
    rc=0
  else
    run_ship "$name" "$out" "$((ENC_DONE * 5))"
    rc=$?
  fi
  if [ "$rc" = "$STOP_RC" ]; then
    set_status "$name" "ship stopped by driver.stop"
    return "$STOP_RC"
  fi
  if [ "$rc" = "$FREE_RC" ]; then
    set_status "$name" "ship stopped: free space"
    return "$FREE_RC"
  fi
  if [ "$rc" = "$NET_RC" ]; then
    set_status "$name" "ship stopped: server not reachable"
    return "$NET_RC"
  fi
  if [ "$rc" != "0" ]; then
    set_status "$name" "ship failed"
    return 4
  fi
  if stop_requested; then
    log "$name: driver.stop found after the ship: the ingest is not started in this run"
    set_status "$name" "shipped; stopped before ingest"
    return "$STOP_RC"
  fi
  set_status "$name" "ingest"
  run_ingest "$name" "$ENC_DONE" "$ENC_ROWS"
  rc=$?
  if [ "$rc" = "$STOP_RC" ]; then
    set_status "$name" "ingest stopped by driver.stop"
    return "$STOP_RC"
  fi
  if [ "$rc" = "$NET_RC" ]; then
    set_status "$name" "ingest stopped: server not reachable"
    return "$NET_RC"
  fi
  if [ "$rc" != "0" ]; then
    set_status "$name" "ingest failed"
    return 5
  fi
  set_status "$name" "finish"
  finish_chunk "$name" "$out" || return "$MARK_RC"
  return 0
}

main() {
  local chunk name rc stopped=0 found=0 f
  # R3-B (M-1): a mistyped work dir must not look like an empty job, and nothing is created under it first. The
  # chunks folder must exist and hold at least one cNNNN.txt file, or the run is refused with exit 2.
  if [ ! -d "$WORK/chunks" ]; then
    echo "refusing to start: the chunks folder $WORK/chunks does not exist (check the work dir); no state, logs or out folder was created" >&2
    return 2
  fi
  for f in "$WORK"/chunks/c[0-9][0-9][0-9][0-9].txt; do
    if [ -f "$f" ]; then found=$(( found + 1 )); fi
  done
  if [ "$found" -eq 0 ]; then
    echo "refusing to start: no cNNNN.txt chunk files in $WORK/chunks; no state, logs or out folder was created" >&2
    return 2
  fi
  if [ "$DRY" != "1" ]; then
    mkdir -p "$WORK/state" "$WORK/logs" "$WORK/out" || return 1
    acquire_pidfile || return 75
    # A driver killed hard leaves its heartbeat sleep-pid file behind. The lock is ours now, so the leftovers go.
    rm -f "$WORK"/logs/heartbeat-sleep-*.pid 2>/dev/null
    legacy_check || return 75
    log "driver start: pid $(self_pid), max-rps $RPS, fetch-concurrency $FC, min free $MIN_FREE_GB GB, encoder $ENCODER ($(sha256sum "$ENCODER" 2>/dev/null | cut -c1-12))"
    if stop_requested; then
      # A stop request left from an earlier run is honoured now and consumed: no step is started.
      rm -f "$DRIVER_STOP"
      log "driver.stop was present at start: no step is started; the file is removed"
      return 0
    fi
  else
    echo "DRY run: no files are written and nothing is started"
    legacy_check || echo "DRY: a real start would refuse (exit 75)"
  fi
  for chunk in "$WORK"/chunks/*.txt; do
    [ -f "$chunk" ] || continue
    name="$(basename "$chunk" .txt)"
    case "$name" in
      c[0-9][0-9][0-9][0-9]) ;;
      *) log "skipping $chunk: the chunk name must be cNNNN"; continue ;;
    esac
    if [ -f "$WORK/state/$name.done" ]; then continue; fi
    if [ "$DRY" != "1" ] && stop_requested; then stopped=1; break; fi
    process_chunk "$name" "$chunk"
    rc=$?
    if [ "$rc" = "$STOP_RC" ]; then stopped=1; break; fi
    if [ "$rc" = "$FREE_RC" ]; then
      log "$name: stopped before a step: free space (see the line above). Free the space and run again to resume"
      return "$rc"
    fi
    if [ "$rc" = "$NET_RC" ]; then
      log "$name: stopped before a step: the server could not be read (ssh). Run again when the server is reachable"
      return "$rc"
    fi
    if [ "$rc" = "$BLOCK_RC" ]; then
      log "$name: stopped: the encoder was halted by a block storm or the pause budget (exit 12). Not retried. Decide when to resume, then run again"
      return "$rc"
    fi
    if [ "$rc" = "$MARK_RC" ]; then
      log "$name: stopped: the chunk was ingested but its done marker could not be written (exit 11). Run again: the chunk is re-verified"
      return "$rc"
    fi
    if [ "$rc" != "0" ]; then
      log "$name: FAILED after all attempts (exit $rc). The local folder and the server inbox are kept. Run again to resume."
      return "$rc"
    fi
  done
  if [ "$stopped" = "1" ]; then
    rm -f "$DRIVER_STOP"
    log "driver.stop honoured: the driver stops after its current step; the chunks not done are resumed by the next run"
    return 0
  fi
  log "all chunks done"
  return 0
}

main
exit $?
