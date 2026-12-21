# Install or update the photo listings worker on this PC and schedule it.
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Server https://…] [-Minutes 5]
# The worker key is asked for once and kept in data\config.json, readable by this
# Windows user only. Remove everything with -Uninstall.
param(
  [string]$Server = 'https://app.omnicoreholding.com',
  [int]$Minutes = 5,
  [string]$TokenFile,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$task = 'Omni photo listings'
$target = Join-Path $env:LOCALAPPDATA 'OmniPhotoListings'

if ($Uninstall) {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
  }
  Write-Output "Schedule removed. Delete $target to remove the files."
  exit 0
}

$node = (Get-Command node -ErrorAction Stop).Source
$claude = (Get-Command claude -ErrorAction Stop).Source
$data = Join-Path $target 'data'
New-Item -ItemType Directory -Force -Path $data | Out-Null
foreach ($name in 'worker.mjs', 'lib.mjs', 'photos.mjs', 'schemas.mjs', 'package.json', 'package-lock.json', 'run-hidden.vbs') {
  Copy-Item (Join-Path $PSScriptRoot $name) $target -Force
}
Copy-Item (Join-Path $PSScriptRoot 'prompts') $target -Recurse -Force
Push-Location $target
try { npm ci --omit=dev --no-fund --no-audit; if ($LASTEXITCODE) { throw 'npm ci failed' } } finally { Pop-Location }

$configFile = Join-Path $data 'config.json'
if (Test-Path $configFile) {
  $config = Get-Content $configFile -Raw | ConvertFrom-Json
} else {
  $token = if ($TokenFile) { (Get-Content $TokenFile -Raw).Trim() } else {
    throw 'First install: pass -TokenFile with the worker key (PHOTO_LISTINGS_WORKER_TOKEN of the server).'
  }
  $config = [pscustomobject]@{ server = $Server; token = $token; claude = $claude }
}
$config.claude = $claude
# Without a byte order mark: Node's JSON.parse rejects it.
[IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json))
icacls $configFile /inheritance:r /grant:r "$($env:USERNAME):F" | Out-Null

# wscript starts it without a console window popping up every few minutes.
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -WorkingDirectory $target `
  -Argument "//B `"$(Join-Path $target 'run-hidden.vbs')`" `"$node`" `"$(Join-Path $target 'worker.mjs')`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes $Minutes)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
  -ExecutionTimeLimit (New-TimeSpan -Hours 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Force `
  -Description 'Turns new Omni Core photo folders into listings with Claude Code on this PC.' | Out-Null
Write-Output "Installed in $target. Runs every $Minutes minutes while you are signed in to Windows. Log: $data\worker.log"
