<#
.SYNOPSIS
Keeps run-chunks.v2.sh (the local eBay photo copy driver) running until every chunk is done.

.DESCRIPTION
Starts the driver detached and hidden. Its stdout and stderr go to <Work>/logs/supervisor-driver.out
and supervisor-driver.err (overwritten on each start; driver.log keeps the history).

If the driver exits while chunks are still missing, it is started again. The wait before a restart
is 30 s, doubling each time, capped at 10 minutes. The count is reset once the driver marks a new
chunk done. After -MaxRestarts starts without a new chunk done, the supervisor gives up with exit 4,
so a chunk that always fails does not loop forever. The driver's exit code is logged on each exit.
Driver exit codes 1 (unreadable or empty chunk), 2 (usage or config), 8 (free space) and 12 (the encoder was
halted by a block storm or the pause budget) need a person, not a retry: the supervisor stops at once with the
same code (round 4, review F11; round 3, R3-G). Codes 9 (server not reached), 11 (done marker not written) and
the rest are restarted as before.

If driver.log has not changed for 20 minutes, the driver is treated as hung. Only the process tree
this supervisor started is killed, and the driver is started again. The driver writes heartbeat lines
every 5 minutes while a step runs, so a quiet driver.log means a stuck step. A driver adopted from an
earlier supervisor is killed only if its command line still names run-chunks.v2.sh for this work folder.

While it runs, the machine is kept awake with SetThreadExecutionState (ES_CONTINUOUS plus
ES_SYSTEM_REQUIRED), and that is cleared on exit. The call and its return value are logged. Everything
the supervisor does is written to <Work>/logs/supervisor.log.

Scope of the start guard: the supervisor refuses to start only while an old driver (run-chunks.sh) or an
old encoder (fetch-encode.cjs) works on the same work folder. Other work folders, such as a test folder,
are not blocked. -CheckLegacy runs only that check (it prints the processes found and exits 0 or 3); the
v2 driver calls it too, so both use the same rule. Before each driver start the supervisor clears a
driver.pid that does not name a live v2 driver for this work folder, and out/cNNNN/encoder.lock files
whose pid is not a running encoder (a reused pid).

-Stop asks the supervisor to stop through the stop file logs/supervisor.stop, so its finally block runs
(the keep-awake request is released and logged). Only after 45 s is it killed. Then the v2 driver is
asked through <Work>/driver.stop: it finishes its current step, stops its encoder cleanly and exits 0.
Only after 5 minutes is the driver's recorded process tree killed (only that pid, and only while its
command line still names this work folder). A supervisor run that starts removes a leftover driver.stop,
but it refuses to start (exit 3) while a live driver for this work folder is still finishing a stop, so
a stop cannot be undone by starting again (review F14).

The supervisor stops on its own when the driver exits 0 before all chunks are done (the driver honoured
driver.stop), so a stop is never undone by a restart.

.PARAMETER Work
Work folder. Default C:/copy-work. C:\copy-work and /c/copy-work are accepted and written in the drive-letter
form. A missing chunks folder is an error (exit 2), not an empty job.

.PARAMETER MaxRps
Requests per second passed to the encoder (1 to 50). Default 10.

.PARAMETER FetchConcurrency
Fetch workers passed to the encoder (1 to 64). Default 16.

.PARAMETER MaxRestarts
Driver starts without a new chunk done before the supervisor gives up (1 to 100). Default 8.

.PARAMETER Status
Print chunk progress, driver and supervisor state, and the last lines of driver.log and supervisor.log.
Starts nothing.

.PARAMETER Stop
Stop this supervisor (through the stop file) and the v2 driver for this work folder. The driver is asked
through driver.stop and has up to 5 minutes to finish its current step (a ship or an ingest runs to its
end; an encode drains its encoder, whose finished rows are kept). Only then is its recorded tree killed.
A killed encoder leaves in-flight URLs unfinished; they are fetched again on the next run, and the next start
clears the stale driver.lock.d, driver.pid and encoder.lock.d. Re-run the supervisor to resume.

.PARAMETER DryRun
Print the decisions that would be made and start, stop or write nothing.

.PARAMETER CheckLegacy
Print any old driver (run-chunks.sh) or old encoder (fetch-encode.cjs) on this work folder and exit 0 (none)
or 3 (some). Starts and writes nothing.

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File F:/apps/rt-ebay-image-copy/backend/scripts/ebay-image-copy/local/supervise-chunks.ps1
#>
[CmdletBinding()]
param(
    [string]$Work = 'C:/copy-work',
    [ValidateRange(1, 50)][int]$MaxRps = 10,
    [ValidateRange(1, 64)][int]$FetchConcurrency = 16,
    [ValidateRange(1, 100)][int]$MaxRestarts = 8,
    [switch]$Status,
    [switch]$Stop,
    [switch]$DryRun,
    [switch]$CheckLegacy
)

$ErrorActionPreference = 'Stop'

$HereDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DriverScript = Join-Path $HereDir 'run-chunks.v2.sh'
# One canonical form for every path and comparison: drive letter, forward slashes, no trailing slash.
# C:\copy-work, C:/copy-work and /c/copy-work all become C:/copy-work (MUST 11).
$WorkFwd = ([string]$Work).Trim().Trim('"') -replace '\\', '/'
if ($WorkFwd -match '^/([A-Za-z])(/.*)?$') { $WorkFwd = $Matches[1] + ':' + $Matches[2] }
if ($WorkFwd -match '^([A-Za-z]):(.*)$') { $WorkFwd = $Matches[1].ToUpperInvariant() + ':' + $Matches[2] }
$WorkFwd = $WorkFwd.TrimEnd('/')
if ($WorkFwd -notmatch '^[A-Z]:/[^/]') {
    Write-Host ("ERROR: -Work must be an absolute folder such as C:/copy-work, got: {0}" -f $Work)
    exit 2
}
$WorkWin = $WorkFwd -replace '/', '\'
$LogsDir = Join-Path $WorkWin 'logs'
$StateDir = Join-Path $WorkWin 'state'
$ChunksDir = Join-Path $WorkWin 'chunks'
$OutDir = Join-Path $WorkWin 'out'
$DriverLog = Join-Path $WorkWin 'driver.log'
$DriverPidFile = Join-Path $WorkWin 'driver.pid'
$DriverStopFile = Join-Path $WorkWin 'driver.stop'
$SupLog = Join-Path $LogsDir 'supervisor.log'
$SupPidFile = Join-Path $LogsDir 'supervisor.pid'
$SupStateFile = Join-Path $LogsDir 'supervisor-state.json'
$SupStopFile = Join-Path $LogsDir 'supervisor.stop'
$DriverOut = Join-Path $LogsDir 'supervisor-driver.out'
$DriverErr = Join-Path $LogsDir 'supervisor-driver.err'
$HangMinutes = 20
$PollSeconds = 30
$MaxRestartWaitSeconds = 600
$StopGraceSeconds = 45
$DriverStopWaitSeconds = 300   # -Stop waits this long for the driver to finish its step, then kills its recorded tree
$ES_CONTINUOUS = [uint32]2147483648
$ES_SYSTEM_REQUIRED = [uint32]1

function Write-SupLog {
    param([string]$Message)
    $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    if ($DryRun) {
        Write-Host ('DRYRUN ' + $line)
        return
    }
    Write-Host $line
    try {
        # Creates logs\ only under a work folder that exists, so a mistyped -Work does not create a new tree.
        if ((-not (Test-Path -LiteralPath $LogsDir)) -and (Test-Path -LiteralPath $WorkWin -PathType Container)) {
            New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
        }
        Add-Content -LiteralPath $SupLog -Value $line -Encoding UTF8
    } catch {
        # A locked or unwritable log must not stop supervision; the line is still shown on the console.
        Write-Host ('supervisor.log could not be written: ' + $_.Exception.Message)
    }
}

function Get-ChunkNames {
    if (-not (Test-Path -LiteralPath $ChunksDir)) { return @() }
    return @(Get-ChildItem -LiteralPath $ChunksDir -Filter '*.txt' |
        Where-Object { $_.BaseName -match '^c\d{4}$' } |
        ForEach-Object { $_.BaseName } |
        Sort-Object)
}

# A missing chunks folder is an error, not an empty job: a wrong -Work must never look like "nothing to do" (M-1).
function Test-ChunksFolder {
    return (Test-Path -LiteralPath $ChunksDir -PathType Container)
}

function Get-DoneCount {
    $n = 0
    foreach ($name in (Get-ChunkNames)) {
        if (Test-Path -LiteralPath (Join-Path $StateDir ($name + '.done'))) { $n++ }
    }
    return $n
}

function Test-PidAlive {
    param([int]$ProcessId)
    if ($ProcessId -le 0) { return $false }
    return ($null -ne (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue))
}

function Read-IntFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    $text = Get-Content -LiteralPath $Path -TotalCount 1 -ErrorAction SilentlyContinue
    $value = 0
    if ([int]::TryParse(([string]$text).Trim(), [ref]$value)) { return $value }
    return 0
}

function Read-State {
    if (-not (Test-Path -LiteralPath $SupStateFile)) { return $null }
    try {
        return (Get-Content -LiteralPath $SupStateFile -Raw | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function Save-State {
    param([int]$DriverPid, [int]$SupervisorPid)
    if ($DryRun) { return }
    $obj = [ordered]@{
        supervisorPid    = $SupervisorPid
        driverPid        = $DriverPid
        work             = $WorkFwd
        maxRps           = $MaxRps
        fetchConcurrency = $FetchConcurrency
        updated          = (Get-Date).ToString('s')
    }
    $obj | ConvertTo-Json | Set-Content -LiteralPath $SupStateFile -Encoding UTF8
}

function Get-CommandLineOf {
    param([int]$ProcessId)
    $proc = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId={0}" -f $ProcessId) -ErrorAction SilentlyContinue
    if ($null -eq $proc) { return '' }
    return [string]$proc.CommandLine
}

# Turns C:/copy-work, C:\copy-work and /c/copy-work into one form (c:/copy-work) for comparing paths.
function Get-CanonPath {
    param([string]$Path)
    $s = ([string]$Path).Trim().Trim('"') -replace '\\', '/'
    if ($s -match '^/([A-Za-z])/(.*)$') {
        $s = $Matches[1].ToUpperInvariant() + ':/' + $Matches[2]
    } elseif ($s -match '^/([A-Za-z])$') {
        $s = $Matches[1].ToUpperInvariant() + ':/'
    }
    return $s.TrimEnd('/').ToLowerInvariant()
}

# The work argument of a driver command line. It may be quoted (a work folder with a space in its name) or bare.
# Returns an empty string when the script name is not followed by an argument (review F22).
function Get-DriverWorkArg {
    param([string]$CommandLine, [string]$ScriptName)
    $pattern = [regex]::Escape($ScriptName) + '"?\s+(?:"([^"]+)"|([^"\s]+))'
    $m = [regex]::Match($CommandLine, $pattern)
    if (-not $m.Success) { return '' }
    if ($m.Groups[1].Success) { return [string]$m.Groups[1].Value }
    return [string]$m.Groups[2].Value
}

# True when the pid is a live v2 driver (run-chunks.v2.sh) whose work argument is this work folder.
# The command line is checked, so a pid that was reused by another process is not trusted.
function Test-V2DriverFor {
    param([int]$ProcessId)
    if ($ProcessId -le 0 -or -not (Test-PidAlive $ProcessId)) { return $false }
    $cl = Get-CommandLineOf $ProcessId
    $arg = Get-DriverWorkArg -CommandLine $cl -ScriptName 'run-chunks.v2.sh'
    if ($arg -eq '') { return $false }
    return ((Get-CanonPath $arg) -eq $WorkCanon)
}

# True while a driver is running. A driver this supervisor started is judged by its Process object, which
# holds the handle, so a reused pid cannot fool the check. An adopted driver (started by an earlier
# supervisor) is judged by its command line.
function Test-DriverAlive {
    param($Drv)
    if ($null -eq $Drv) { return $false }
    if ($Drv -is [System.Diagnostics.Process]) {
        try { return (-not $Drv.HasExited) } catch { return $false }
    }
    return (Test-V2DriverFor ([int]$Drv.Id))
}

function Test-DriverAdopted {
    param($Drv)
    return (($null -ne $Drv) -and ($Drv -isnot [System.Diagnostics.Process]))
}

# Exit code from the driver's own last line ("driver exit N", written by its exit trap). Returns -1 when the last
# line is not that line, or when driver.log was last written before -Since, so a line left by an earlier driver is
# never used.
function Get-DriverExitFromLog {
    param([datetime]$Since)
    if (-not (Test-Path -LiteralPath $DriverLog)) { return -1 }
    $item = Get-Item -LiteralPath $DriverLog
    if ($item.LastWriteTime -lt $Since) { return -1 }
    $last = Get-Content -LiteralPath $DriverLog -Tail 1 -ErrorAction SilentlyContinue
    $m = [regex]::Match([string]$last, '\] driver exit (\d+)\s*$')
    if (-not $m.Success) { return -1 }
    return [int]$m.Groups[1].Value
}

# True when the pid is a live supervisor script process (supervise-chunks.ps1).
function Test-SupervisorAlive {
    param([int]$ProcessId)
    if ($ProcessId -le 0 -or -not (Test-PidAlive $ProcessId)) { return $false }
    return ((Get-CommandLineOf $ProcessId) -match 'supervise-chunks\.ps1')
}

# Old driver (run-chunks.sh) and old encoder (fetch-encode.cjs) processes that work on this work folder.
# The supervisor will not start the v2 driver beside one. Processes on other work folders are ignored.
function Get-LegacyDrivers {
    $hits = @()
    foreach ($p in @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)) {
        $cl = [string]$p.CommandLine
        if ($cl -eq '' -or $cl -match 'run-chunks\.v2\.sh' -or $cl -match 'fetch-encode\.v2\.cjs') { continue }
        $hit = $false
        if ($cl -match 'run-chunks\.sh') {
            $arg = Get-DriverWorkArg -CommandLine $cl -ScriptName 'run-chunks.sh'
            if ($arg -ne '' -and (Get-CanonPath $arg) -eq $WorkCanon) { $hit = $true }
        } elseif ($cl -match 'fetch-encode\.cjs') {
            $m = [regex]::Match($cl, '--out\s+(?:"([^"]+)"|([^"\s]+))')
            $outArg = ''
            if ($m.Success) {
                if ($m.Groups[1].Success) { $outArg = [string]$m.Groups[1].Value } else { $outArg = [string]$m.Groups[2].Value }
            }
            if ($outArg -ne '' -and (Get-CanonPath $outArg).StartsWith($WorkCanon + '/out/')) { $hit = $true }
        }
        if ($hit) { $hits += ('{0}: {1}' -f $p.ProcessId, $cl) }
    }
    return @($hits)
}

# First line of a lock's record: the pid file of a folder lock, or the file itself. '' when missing or empty.
function Read-LockRecordText {
    param([string]$LockPath, [bool]$IsDir)
    $recordFile = $LockPath
    if ($IsDir) { $recordFile = Join-Path $LockPath 'pid' }
    if (-not (Test-Path -LiteralPath $recordFile -PathType Leaf)) { return '' }
    $text = Get-Content -LiteralPath $recordFile -TotalCount 1 -ErrorAction SilentlyContinue
    return ([string]$text).Trim()
}

# Removes one stale encoder lock without a check-then-delete race (MUST 7, R3-D). The lock is first moved aside
# (one rename). Its record is read again from the moved copy, and the lock is deleted only when that record is the
# one the decision was made on. Otherwise it is moved back, because another encoder took it in between.
function Remove-EncoderLockAtomic {
    param([string]$LockPath, [bool]$IsDir, [string]$DecidedText, [string]$Reason)
    $tomb = $LockPath + '.stale-' + [guid]::NewGuid().ToString('N')
    try {
        Move-Item -LiteralPath $LockPath -Destination $tomb -ErrorAction Stop
    } catch {
        Write-SupLog ("could not move the stale encoder lock {0} aside: {1}" -f $LockPath, $_.Exception.Message)
        return
    }
    $nowText = Read-LockRecordText -LockPath $tomb -IsDir $IsDir
    if ($nowText -eq $DecidedText) {
        Write-SupLog ("removing stale encoder lock {0} ({1})" -f $LockPath, $Reason)
        Remove-Item -LiteralPath $tomb -Recurse -Force -ErrorAction SilentlyContinue
        return
    }
    try {
        Move-Item -LiteralPath $tomb -Destination $LockPath -ErrorAction Stop
        Write-SupLog ("encoder lock {0} was taken again before the removal; it is kept" -f $LockPath)
    } catch {
        Write-SupLog ("encoder lock moved to {0} could not be put back: {1}" -f $tomb, $_.Exception.Message)
    }
}

# Removes out/cNNNN/encoder.lock files whose pid is not a running encoder. The encoder also reclaims
# dead-pid locks, but a reused pid would block it, so the supervisor checks the command line too.
# Fail closed (R3-D): a lock is removed only when its pid is provably not running, or its command line is
# readable and is not an encoder, or it has no complete record and is over 60 s old. An unreadable command
# line keeps the lock, as the encoder does (a draining encoder of a killed driver still holds its lock).
function Clear-StaleEncoderLocks {
    if (-not (Test-Path -LiteralPath $OutDir)) { return }
    # encoder.lock.d is the v2 mkdir lock (a folder holding a pid file). encoder.lock is the old file lock.
    $locks = @(Get-ChildItem -LiteralPath $OutDir -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        foreach ($leaf in @('encoder.lock.d', 'encoder.lock')) {
            $candidate = Join-Path $_.FullName $leaf
            if (Test-Path -LiteralPath $candidate) { $candidate }
        }
    })
    foreach ($lock in $locks) {
        $isDir = Test-Path -LiteralPath $lock -PathType Container
        $text = Read-LockRecordText -LockPath $lock -IsDir $isDir
        $holder = 0
        [void][int]::TryParse($text, [ref]$holder)
        $stale = $false
        $reason = ''
        if ($holder -le 0) {
            $ageSec = ((Get-Date) - (Get-Item -LiteralPath $lock -Force).LastWriteTime).TotalSeconds
            if ($ageSec -gt 60) {
                $stale = $true
                $reason = ('no complete record for {0:N0} s' -f $ageSec)
            }
        } elseif (-not (Test-PidAlive $holder)) {
            $stale = $true
            $reason = ('pid {0} is not running' -f $holder)
        } else {
            $cl = Get-CommandLineOf $holder
            if ($cl -ne '' -and $cl -notmatch 'fetch-encode') {
                $stale = $true
                $reason = ('pid {0} is not an encoder' -f $holder)
            }
        }
        if (-not $stale) { continue }
        if ($DryRun) {
            Write-SupLog ("would remove stale encoder lock {0} ({1})" -f $lock, $reason)
            continue
        }
        Remove-EncoderLockAtomic -LockPath $lock -IsDir $isDir -DecidedText $text -Reason $reason
    }
}

# driver.pid is trusted only when it names a live v2 driver for this work folder. A dead pid or a reused
# pid would make the driver refuse to start, and the supervisor would then retry forever.
function Clear-StaleDriverPid {
    $pidNow = Read-IntFile $DriverPidFile
    if ($pidNow -le 0) { return }
    if (Test-V2DriverFor $pidNow) { return }
    Write-SupLog ("removing driver.pid (pid {0} is not a running v2 driver for this work folder)" -f $pidNow)
    if (-not $DryRun) { Remove-Item -LiteralPath $DriverPidFile -Force -ErrorAction SilentlyContinue }
}

function Get-BashExe {
    $roots = @()
    if ($env:ProgramFiles) { $roots += (Join-Path $env:ProgramFiles 'Git') }
    if (${env:ProgramFiles(x86)}) { $roots += (Join-Path ${env:ProgramFiles(x86)} 'Git') }
    if ($env:LOCALAPPDATA) { $roots += (Join-Path $env:LOCALAPPDATA 'Programs\Git') }
    foreach ($root in $roots) {
        foreach ($rel in @('usr\bin\bash.exe', 'bin\bash.exe')) {
            $candidate = Join-Path $root $rel
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
    }
    throw 'Git for Windows bash.exe was not found (looked under Program Files, Program Files (x86) and LocalAppData)'
}

function Start-Driver {
    $bash = Get-BashExe
    $script = $DriverScript -replace '\\', '/'
    $argString = '"{0}" "{1}" {2} {3}' -f $script, $WorkFwd, $MaxRps, $FetchConcurrency
    if ($DryRun) {
        Write-SupLog ('would start the driver: "{0}" {1}' -f $bash, $argString)
        return $null
    }
    if (-not (Test-Path -LiteralPath $LogsDir)) {
        New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
    }
    return (Start-Process -FilePath $bash -ArgumentList $argString -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $DriverOut -RedirectStandardError $DriverErr)
}

function Set-KeepAwake {
    param([bool]$On)
    if ($DryRun) {
        Write-SupLog ('would ' + $(if ($On) { 'keep the machine awake' } else { 'release the keep-awake request' }))
        return
    }
    if (-not ('EbayCopyPower' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class EbayCopyPower {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);
}
'@
    }
    # The return value is the previous thread state. The API documents 0 as failure. The request itself
    # can only be read from an elevated shell (powercfg /requests); see the operations doc.
    if ($On) {
        $prev = [EbayCopyPower]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)
        $what = 'keep-awake request set (ES_CONTINUOUS | ES_SYSTEM_REQUIRED)'
    } else {
        $prev = [EbayCopyPower]::SetThreadExecutionState($ES_CONTINUOUS)
        $what = 'keep-awake request released (ES_CONTINUOUS only)'
    }
    if ($prev -eq 0) {
        Write-SupLog ('{0}: SetThreadExecutionState returned 0, which the API documents as failure; the PC may sleep' -f $what)
    } else {
        Write-SupLog ('{0}: previous thread state 0x{1:X8}' -f $what, $prev)
    }
}

# Sleeps in 2 s steps and returns early when a stop has been requested (see -Stop).
function Wait-Poll {
    param([int]$Seconds)
    for ($i = 0; $i -lt $Seconds; $i += 2) {
        if (Test-Path -LiteralPath $SupStopFile) { return }
        Start-Sleep -Seconds 2
    }
}

function Get-DriverQuietMinutes {
    param([datetime]$StartedAt)
    $last = $StartedAt
    if (Test-Path -LiteralPath $DriverLog) {
        $written = (Get-Item -LiteralPath $DriverLog).LastWriteTime
        if ($written -gt $last) { $last = $written }
    }
    return ((Get-Date) - $last).TotalMinutes
}

# Kills a process tree. Only used for driver pids this supervisor started (or adopted, after the
# command line check below), never for arbitrary processes.
function Stop-DriverTree {
    param([int]$ProcessId, [string]$Reason, [switch]$Graceful, [switch]$RequireDriverIdentity)
    if (-not (Test-PidAlive $ProcessId)) { return }
    if ($DryRun) {
        Write-SupLog ("would stop the driver tree of pid {0} ({1})" -f $ProcessId, $Reason)
        return
    }
    # A pid read from a state file is not held by a handle, so it is checked again right before any kill
    # (review F13): a pid reused since the caller's check is not killed.
    if ($RequireDriverIdentity -and -not (Test-V2DriverFor $ProcessId)) {
        Write-SupLog ("pid {0} is no longer a v2 driver for this work folder; not killed" -f $ProcessId)
        return
    }
    Write-SupLog ("stopping the driver tree of pid {0} ({1})" -f $ProcessId, $Reason)
    if ($Graceful) {
        cmd.exe /c ("taskkill /PID {0} /T >nul 2>&1" -f $ProcessId) | Out-Null
        for ($i = 0; $i -lt 20; $i++) {
            if (-not (Test-PidAlive $ProcessId)) {
                Write-SupLog ("driver pid {0} closed after the close request" -f $ProcessId)
                return
            }
            Start-Sleep -Seconds 1
        }
        Write-SupLog ("driver pid {0} did not close within 20 s (a hidden driver ignores the close request); forcing the kill" -f $ProcessId)
    }
    if ($RequireDriverIdentity -and -not (Test-V2DriverFor $ProcessId)) {
        Write-SupLog ("pid {0} is no longer a v2 driver for this work folder; not killed" -f $ProcessId)
        return
    }
    cmd.exe /c ("taskkill /PID {0} /T /F >nul 2>&1" -f $ProcessId) | Out-Null
    Start-Sleep -Milliseconds 500
    if (Test-PidAlive $ProcessId) {
        Write-SupLog ("driver pid {0} is still alive after the forced kill" -f $ProcessId)
    } else {
        Write-SupLog ("driver tree of pid {0} is gone; the next start clears its driver.pid and any encoder.lock" -f $ProcessId)
    }
}

function Show-Status {
    $names = Get-ChunkNames
    $total = $names.Count
    $done = Get-DoneCount
    Write-Host ("chunks: {0} done of {1}" -f $done, $total)
    $missing = @($names | Where-Object { -not (Test-Path -LiteralPath (Join-Path $StateDir ($_ + '.done'))) })
    if ($missing.Count -gt 0) {
        $shown = @($missing | Select-Object -First 5)
        $more = ''
        if ($missing.Count -gt 5) { $more = ' ...' }
        Write-Host ('missing: ' + ($shown -join ', ') + $more)
    }
    $drv = Read-IntFile $DriverPidFile
    $drvState = 'not running'
    if ($drv -gt 0 -and (Test-V2DriverFor $drv)) {
        $drvState = 'running'
    } elseif ($drv -gt 0 -and (Test-PidAlive $drv)) {
        $drvState = 'pid is alive but is not a v2 driver for this work folder'
    }
    Write-Host ("driver.pid: {0} ({1})" -f $drv, $drvState)
    $st = Read-State
    if ($null -ne $st) {
        $supState = 'not running'
        if ([int]$st.supervisorPid -gt 0 -and (Test-SupervisorAlive -ProcessId ([int]$st.supervisorPid))) { $supState = 'running' }
        Write-Host ("supervisor: pid {0} ({1}), last state update {2}" -f $st.supervisorPid, $supState, $st.updated)
    } else {
        Write-Host 'supervisor: no state file'
    }
    $legacy = Get-LegacyDrivers
    if ($legacy.Count -gt 0) {
        Write-Host ('WARNING, old driver run-chunks.sh is running: ' + ($legacy -join ' | '))
    }
    Write-Host 'last driver.log lines:'
    if (Test-Path -LiteralPath $DriverLog) {
        Get-Content -LiteralPath $DriverLog -Tail 8 | ForEach-Object { Write-Host ('  ' + $_) }
    }
    Write-Host 'last supervisor.log lines:'
    if (Test-Path -LiteralPath $SupLog) {
        Get-Content -LiteralPath $SupLog -Tail 5 | ForEach-Object { Write-Host ('  ' + $_) }
    }
}

# Prints the old driver and encoder processes on this work folder. Exit 0 = none, 3 = some. Writes nothing.
function Invoke-CheckLegacy {
    $legacy = Get-LegacyDrivers
    if ($legacy.Count -gt 0) {
        foreach ($l in $legacy) { Write-Host ('OLD ' + $l) }
        return 3
    }
    Write-Host 'no old driver or encoder works on this work folder'
    return 0
}

function Invoke-Stop {
    $st = Read-State
    $supPid = 0
    $drvPid = 0
    # The state file can be stale (pids of an earlier run) while the live supervisor and driver wrote their pid files
    # (T10d). Each candidate is taken only when it is live as the right kind of process, so a dead state value never
    # hides a live pid file, and a reused pid is not trusted.
    $supCands = @()
    $drvCands = @()
    if ($null -eq $st) {
        Write-SupLog 'no supervisor state file; using supervisor.pid and driver.pid instead'
    } else {
        $supCands += [int]$st.supervisorPid
        $drvCands += [int]$st.driverPid
    }
    $supCands += (Read-IntFile $SupPidFile)
    $drvCands += (Read-IntFile $DriverPidFile)
    foreach ($c in $supCands) {
        if ($c -gt 0 -and (Test-SupervisorAlive -ProcessId $c)) { $supPid = $c; break }
    }
    # 1. The supervisor goes first, so it cannot start the driver again. It is asked through its stop file,
    #    so its finally block runs (keep-awake released and logged). Only if it does not stop is it killed.
    if ($supPid -gt 0 -and $supPid -ne $PID -and (Test-SupervisorAlive -ProcessId $supPid)) {
        if ($DryRun) {
            Write-SupLog ("would ask supervisor pid {0} to stop (stop file; forced kill after {1} s)" -f $supPid, $StopGraceSeconds)
        } else {
            Write-SupLog ("asking supervisor pid {0} to stop (stop file)" -f $supPid)
            Set-Content -LiteralPath $SupStopFile -Value 'stop' -Encoding ASCII
            $gone = $false
            for ($i = 0; $i -lt $StopGraceSeconds; $i++) {
                # R3-C: judged by the command line, as the kill below is, so a reused pid is not waited on.
                if (-not (Test-SupervisorAlive -ProcessId $supPid)) { $gone = $true; break }
                Start-Sleep -Seconds 1
            }
            if ($gone) {
                Write-SupLog ("supervisor pid {0} stopped" -f $supPid)
            } elseif (Test-SupervisorAlive -ProcessId $supPid) {
                Write-SupLog ("supervisor pid {0} did not stop within {1} s; forcing the kill" -f $supPid, $StopGraceSeconds)
                Stop-Process -Id $supPid -Force
            } else {
                Write-SupLog ("supervisor pid {0} is no longer a supervisor; not killed" -f $supPid)
            }
        }
    }
    # 2. The driver is asked through driver.stop. It finishes its current step, stops its encoder cleanly and
    #    exits 0. Only after DriverStopWaitSeconds is its tree killed: only the pid recorded in the state file
    #    (and only while its command line still names this work folder).
    #    F5: the supervisor may have started a driver while it was stopping, so the pid candidates are read again
    #    now, after the supervisor has gone, rather than at the start of this function.
    $drvCandsNow = @()
    $stNow = Read-State
    if ($null -ne $stNow) { $drvCandsNow += [int]$stNow.driverPid }
    $drvCandsNow += (Read-IntFile $DriverPidFile)
    $drvPid = 0
    foreach ($c in $drvCandsNow) {
        if ($c -gt 0 -and (Test-V2DriverFor $c)) { $drvPid = $c; break }
    }
    if ($drvPid -gt 0) {
        if (Test-V2DriverFor $drvPid) {
            if ($DryRun) {
                Write-SupLog ("would write driver.stop and wait up to {0} s for driver pid {1}; then kill its recorded tree" -f $DriverStopWaitSeconds, $drvPid)
            } else {
                Write-SupLog ("asking driver pid {0} to stop after its current step (driver.stop, up to {1} s)" -f $drvPid, $DriverStopWaitSeconds)
                Set-Content -LiteralPath $DriverStopFile -Value 'stop' -Encoding ASCII
                $gone = $false
                for ($i = 0; $i -lt $DriverStopWaitSeconds; $i++) {
                    if (-not (Test-V2DriverFor $drvPid)) { $gone = $true; break }
                    Start-Sleep -Seconds 1
                }
                if ($gone) {
                    Write-SupLog ("driver pid {0} stopped after the stop request" -f $drvPid)
                } else {
                    Write-SupLog ("driver pid {0} did not stop within {1} s; forcing the kill of its recorded tree" -f $drvPid, $DriverStopWaitSeconds)
                    Stop-DriverTree -ProcessId $drvPid -Reason 'stop timeout' -RequireDriverIdentity
                }
            }
        } elseif (Test-PidAlive $drvPid) {
            Write-SupLog ("pid {0} is not a v2 driver for this work folder; leaving it alone" -f $drvPid)
        }
    }
    if (-not $DryRun) {
        if (Test-Path -LiteralPath $SupStopFile) { Remove-Item -LiteralPath $SupStopFile -Force }
        if (Test-Path -LiteralPath $DriverStopFile) { Remove-Item -LiteralPath $DriverStopFile -Force }
        Clear-StaleDriverPid
        Clear-StaleEncoderLocks
        if (Test-Path -LiteralPath $SupPidFile) {
            Remove-Item -LiteralPath $SupPidFile -Force
        }
    }
    Write-SupLog 'stop finished; re-run the supervisor to resume'
}

function Invoke-DryRun {
    $names = Get-ChunkNames
    $total = $names.Count
    $done = Get-DoneCount
    Write-Host ("DRYRUN chunks: {0} done of {1}" -f $done, $total)
    if ($done -ge $total) {
        Write-Host 'DRYRUN all chunks are done; the supervisor would exit 0 at once'
        return 0
    }
    $legacy = Get-LegacyDrivers
    if ($legacy.Count -gt 0) {
        Write-Host ('DRYRUN would refuse to start: the old driver is running: ' + ($legacy -join ' | '))
        return 3
    }
    $otherSup = Read-IntFile $SupPidFile
    if ($otherSup -gt 0 -and $otherSup -ne $PID -and (Test-SupervisorAlive -ProcessId $otherSup)) {
        Write-Host ("DRYRUN would refuse to start: supervisor pid {0} is already running" -f $otherSup)
        return 3
    }
    Clear-StaleDriverPid
    Clear-StaleEncoderLocks
    $drv = Read-IntFile $DriverPidFile
    if ($drv -gt 0 -and (Test-V2DriverFor $drv)) {
        Write-Host ("DRYRUN would adopt the running driver pid {0}" -f $drv)
    } else {
        Start-Driver | Out-Null
    }
    Write-Host ("DRYRUN would keep the machine awake; restart the driver after {0} min without driver.log activity, and give up after {1} starts without progress" -f $HangMinutes, $MaxRestarts)
    Write-Host 'DRYRUN nothing was started or written'
    return 0
}

function Invoke-Supervise {
    $names = Get-ChunkNames
    $total = $names.Count
    if ($total -eq 0) {
        # F9: an empty chunks folder is an error (exit 2), as the driver treats it, not a finished job.
        Write-SupLog ("no chunk files (cNNNN.txt) in {0}: refusing to start; check -Work" -f $ChunksDir)
        return 2
    }
    if ((Get-DoneCount) -ge $total) {
        Write-SupLog ("all {0} chunks are already done" -f $total)
        return 0
    }
    $legacy = Get-LegacyDrivers
    if ($legacy.Count -gt 0) {
        Write-SupLog ('refusing to start: the old driver run-chunks.sh is running (' + ($legacy -join ' | ') + ')')
        return 3
    }
    $otherSup = Read-IntFile $SupPidFile
    if ($otherSup -gt 0 -and $otherSup -ne $PID -and (Test-SupervisorAlive -ProcessId $otherSup)) {
        Write-SupLog ("refusing to start: supervisor pid {0} is already running" -f $otherSup)
        return 3
    }
    if (-not (Test-Path -LiteralPath $LogsDir)) {
        New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
    }
    if (Test-Path -LiteralPath $SupStopFile) { Remove-Item -LiteralPath $SupStopFile -Force }
    # A new supervisor run means "run". A driver.stop left by an earlier -Stop is cleared here, unless the driver
    # it asks to stop is still running: that stop is in progress, so this run refuses to start (review F14).
    if (Test-Path -LiteralPath $DriverStopFile) {
        $stopPid = Read-IntFile $DriverPidFile
        if ($stopPid -gt 0 -and (Test-V2DriverFor $stopPid)) {
            Write-SupLog ("refusing to start: driver.stop is present and driver pid {0} is still finishing its stop; run the supervisor again after it has exited" -f $stopPid)
            return 3
        }
        Write-SupLog 'removing a leftover driver.stop: this supervisor run starts the driver'
        Remove-Item -LiteralPath $DriverStopFile -Force
    }
    Set-Content -LiteralPath $SupPidFile -Value $PID -Encoding ASCII

    $driver = $null
    $starts = 0            # driver starts since the last new chunk done
    $doneAtLastStart = -1
    $awake = $false
    try {
        Set-KeepAwake -On $true
        $awake = $true
        Write-SupLog ("supervisor pid {0} started: {1} chunks, max-rps {2}, fetch-concurrency {3}, give up after {4} starts without progress" -f $PID, $total, $MaxRps, $FetchConcurrency, $MaxRestarts)
        Clear-StaleDriverPid
        Clear-StaleEncoderLocks
        # Adopt a v2 driver that an earlier supervisor started and that is still running.
        $adopt = Read-IntFile $DriverPidFile
        if ($adopt -gt 0 -and (Test-V2DriverFor $adopt)) {
            $driver = [pscustomobject]@{ Id = $adopt }
            Write-SupLog ("adopted the running driver pid {0}" -f $adopt)
            Save-State -DriverPid $adopt -SupervisorPid $PID
        }
        $driverStarted = Get-Date

        while ($true) {
            try {
                if (Test-Path -LiteralPath $SupStopFile) {
                    Write-SupLog 'stop requested through the stop file; the supervisor exits (the driver is left to -Stop)'
                    return 0
                }
                $done = Get-DoneCount
                if ($done -ge $total) {
                    Write-SupLog ("all {0} chunks are done" -f $total)
                    return 0
                }

                if ($null -ne $driver -and (Test-DriverAlive $driver)) {
                    $quiet = Get-DriverQuietMinutes -StartedAt $driverStarted
                    if ($quiet -gt $HangMinutes) {
                        Write-SupLog ("driver pid {0} has not written driver.log for {1:N0} minutes; treating it as hung" -f $driver.Id, $quiet)
                        # A driver adopted from an earlier supervisor is killed only while its command line still
                        # names run-chunks.v2.sh for this work folder. A started driver is held by its handle.
                        if ((Test-DriverAdopted $driver) -and -not (Test-V2DriverFor ([int]$driver.Id))) {
                            Write-SupLog ("pid {0} is no longer a v2 driver for this work folder; not stopping it" -f $driver.Id)
                        } else {
                            Stop-DriverTree -ProcessId ([int]$driver.Id) -Reason 'hang'
                        }
                        $driver = $null
                    }
                }

                if ($null -eq $driver -or -not (Test-DriverAlive $driver)) {
                    if ($null -ne $driver) {
                        $exitedCode = $null
                        if ($driver -is [System.Diagnostics.Process]) {
                            try { $exitedCode = $driver.ExitCode } catch { $exitedCode = $null }
                        }
                        # Windows does not always report the code of a bash process started this way. The driver
                        # writes "driver exit N" as its last line, so that line is used when it is newer than this start.
                        $codeSource = 'Windows'
                        if ($null -eq $exitedCode) {
                            $fromLog = Get-DriverExitFromLog -Since $driverStarted
                            if ($fromLog -ge 0) { $exitedCode = $fromLog; $codeSource = 'driver.log' }
                        }
                        $codeText = 'exit code not known'
                        if ($null -ne $exitedCode) { $codeText = ('exit code {0} from {1}' -f $exitedCode, $codeSource) }
                        Write-SupLog ("driver pid {0} exited ({1}); {2} of {3} chunks are done" -f $driver.Id, $codeText, $done, $total)
                        $driver = $null
                        # The driver exits 0 before all chunks are done only when it honoured driver.stop. Restarting
                        # it would undo a stop, so the supervisor stops too.
                        if ($exitedCode -eq 0) {
                            Write-SupLog 'the driver exited 0 before all chunks were done (it honoured driver.stop); the supervisor stops too. Run the supervisor again to resume'
                            return 0
                        }
                        # 1 (unreadable or empty chunk), 2 (usage or config), 8 (free space) and 12 (the encoder was halted
                        # by a block storm or the pause budget, R3-G) need a person, so a restart would only repeat them.
                        # The supervisor stops with the same code (review F11).
                        if ($exitedCode -eq 1 -or $exitedCode -eq 2 -or $exitedCode -eq 8 -or $exitedCode -eq 12) {
                            Write-SupLog ("the driver exited {0}, which needs a person (see driver.log); the supervisor stops with the same code" -f $exitedCode)
                            return [int]$exitedCode
                        }
                    }
                    if ($doneAtLastStart -ge 0 -and $done -gt $doneAtLastStart) {
                        $starts = 0
                    }
                    if ($starts -ge $MaxRestarts) {
                        Write-SupLog ("giving up: the driver was started {0} times without a new chunk done. Read driver.log and state/*.status, fix the cause, then run the supervisor again" -f $starts)
                        return 4
                    }
                    $legacyNow = Get-LegacyDrivers
                    if ($legacyNow.Count -gt 0) {
                        Write-SupLog 'the old driver run-chunks.sh is running; waiting before starting the v2 driver'
                        Wait-Poll $PollSeconds
                        continue
                    }
                    if ($starts -gt 0) {
                        $wait = [Math]::Min($MaxRestartWaitSeconds, 30 * [Math]::Pow(2, $starts - 1))
                        Write-SupLog ("restart {0}: waiting {1} s" -f $starts, $wait)
                        Wait-Poll ([int]$wait)
                        if (Test-Path -LiteralPath $SupStopFile) { continue }
                    }
                    # F5: a -Stop that arrived during the wait above (or after the loop-top check) must not be
                    # followed by a new driver. Checked again immediately before the start.
                    if (Test-Path -LiteralPath $SupStopFile) { continue }
                    Clear-StaleDriverPid
                    Clear-StaleEncoderLocks
                    $starts++
                    $doneAtLastStart = $done
                    $driver = Start-Driver
                    $driverStarted = Get-Date
                    Write-SupLog ("started the driver as pid {0} ({1} of {2} chunks done; start {3} since progress)" -f $driver.Id, $done, $total, $starts)
                    Save-State -DriverPid $driver.Id -SupervisorPid $PID
                }

                Wait-Poll $PollSeconds
            } catch {
                # Any failure in one pass (a log write, a start, a state write) is logged and the loop goes on.
                Write-SupLog ('supervisor error: ' + $_.Exception.Message + ' (the loop continues)')
                Wait-Poll $PollSeconds
            }
        }
    } finally {
        if ($awake) { Set-KeepAwake -On $false }
        if (Test-Path -LiteralPath $SupPidFile) { Remove-Item -LiteralPath $SupPidFile -Force }
        Write-SupLog 'supervisor exiting; the keep-awake request is released'
    }
}

# Work folder in comparable form, used by the process checks above. Set here because the helpers run
# only after the functions are defined.
$WorkCanon = Get-CanonPath $WorkFwd

if ($CheckLegacy) {
    exit (Invoke-CheckLegacy)
}
if ($Stop) {
    Invoke-Stop
    exit 0
}
if (-not (Test-ChunksFolder)) {
    Write-Host ("ERROR: chunks folder not found: {0}. Check -Work. Nothing was read or written." -f $ChunksDir)
    exit 2
}
if ($Status) {
    Show-Status
    exit 0
}
if ($DryRun) {
    exit (Invoke-DryRun)
}
exit (Invoke-Supervise)
