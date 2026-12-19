# Stops MEOW MUSIC cleanly and starts it again.
#
# Why this exists: Ctrl+C inside start.bat also asks Windows whether to terminate
# the batch file, so it can leave the bot dead (or orphaned) instead of restarting
# it. This script does the restart explicitly:
#
#   1. asks the running bot to shut down over its loopback instance port, so the
#      database is flushed, players are saved and karaoke sessions are cleaned up;
#   2. falls back to a forced stop only if that does not work;
#   3. lets start.bat restart the bot, or opens start.bat itself if it is not
#      running;
#   4. if the bot uses a LOCAL NodeLink (NODE_HOST loopback), also restarts it:
#      kills the master process tree (cluster + source workers included),
#      relaunches it, and waits for its port before the bot comes back.
#
# NodeLink is found by the TCP port it listens on (NODE_PORT, default 3000),
# verified against its command line. Its folder is auto-detected (Desktop\
# NodeLink Bot, Desktop\NodeLink, D:\NODELINK, sibling NodeLink) or passed
# with -NodeLinkPath.
# A remote NODE_HOST is left completely alone.

param(
  [string]$NodeLinkPath
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot

function Get-BotProcesses {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and
      $_.CommandLine.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
      $_.CommandLine -match 'index\.ts'
    }
}

function Get-Supervisor {
  # Match ANY start.bat supervisor, not only ones whose command line embeds
  # $root: a supervisor launched by relative path (`cmd /c start.bat`) has no
  # root in its command line, and missing it is exactly how a second
  # supervisor gets spawned — it then loops forever launching boots that die
  # on the instance lock while the real bot keeps running.
  # Match a real `start.bat` supervisor, not `update-restart.bat` (its name
  # contains "start.bat"). Matching the wrapper made the script believe a
  # supervisor was alive, wait 20 s, then open a second start.bat window.
  Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and $_.CommandLine -match '(?i)(?:^|[\\/\s"])start\.bat(?:"|\s|$)'
    } |
    Select-Object -First 1
}

# index.ts derives this from the bot id in .env: 41000 + (last4 % 1000 || 999).
function Get-InstancePort {
  $envFile = Join-Path $root '.env'
  if (-not (Test-Path $envFile)) { return $null }

  $line = Get-Content $envFile |
    Where-Object { $_ -match '^\s*id\s*=' } |
    Select-Object -First 1
  if (-not $line) { return $null }

  $id = ($line -replace '^\s*id\s*=\s*', '').Trim()
  $id = $id.Trim([char]34).Trim([char]39)
  if ($id.Length -eq 0) { return $null }

  $tail = if ($id.Length -ge 4) { $id.Substring($id.Length - 4) } else { $id }
  $number = 0
  if (-not [int]::TryParse($tail, [ref]$number)) { return $null }

  $offset = $number % 1000
  if ($offset -eq 0) { $offset = 999 }
  return 41000 + $offset
}

function Send-Restart([int]$Port) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $pending = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $pending.AsyncWaitHandle.WaitOne(1500)) {
      $client.Close()
      return $false
    }
    $client.EndConnect($pending)
    $stream = $client.GetStream()
    $bytes = [System.Text.Encoding]::ASCII.GetBytes("restart`n")
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    Start-Sleep -Milliseconds 250
    $client.Close()
    return $true
  } catch {
    return $false
  }
}

function Get-EnvValue([string]$Name) {
  $envFile = Join-Path $root '.env'
  if (-not (Test-Path $envFile)) { return $null }
  $line = Get-Content $envFile |
    Where-Object { $_ -match "^\s*$Name\s*=" } |
    Select-Object -First 1
  if (-not $line) { return $null }
  return (($line -split '=', 2)[1]).Trim().Trim([char]34).Trim([char]39)
}

function Resolve-NodeLinkPath {
  if ($NodeLinkPath) {
    if (Test-Path (Join-Path $NodeLinkPath 'src\index.ts')) { return $NodeLinkPath }
    Write-Host "WARNING: -NodeLinkPath '$NodeLinkPath' has no src\index.ts; using it anyway."
    return $NodeLinkPath
  }
  $candidates = @(
    (Join-Path $env:USERPROFILE 'Desktop\NodeLink Bot'),
    (Join-Path $env:USERPROFILE 'Desktop\NodeLink'),
    'D:\NODELINK',
    (Join-Path (Split-Path $root -Parent) 'NodeLink'),
    (Join-Path (Split-Path $root -Parent) 'NodeLink Bot')
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path (Join-Path $candidate 'src\index.ts'))) {
      return (Resolve-Path $candidate).Path
    }
  }
  return $null
}

function Get-NodeLinkMasterPid([int]$Port, [string]$Path) {
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($conn -and $conn.OwningProcess -gt 0) {
    $proc = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $conn.OwningProcess) -ErrorAction SilentlyContinue
    $cmd = if ($proc) { $proc.CommandLine } else { '' }
    $looksLikeNode =
      ($cmd -match 'index\.ts' -and $cmd -notmatch 'tsx') -or
      ($Path -and $cmd -and $cmd.IndexOf($Path, [StringComparison]::OrdinalIgnoreCase) -ge 0)
    if ($looksLikeNode) { return $conn.OwningProcess }
    Write-Host "WARNING: port $Port is owned by PID $($conn.OwningProcess) but it does not look like NodeLink; leaving it alone."
    return $null
  }
  if ($Path) {
    $master = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object {
        $_.CommandLine -and
        $_.CommandLine.IndexOf($Path, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $_.CommandLine -match 'src[\\/]index\.ts'
      } |
      Select-Object -First 1
    if ($master) { return $master.ProcessId }
  }
  return $null
}

function Stop-ProcessTree([int]$RootPid) {
  & taskkill.exe /PID $RootPid /T /F 2>&1 | ForEach-Object { Write-Host "  $_" }
  Start-Sleep -Milliseconds 500
  if (Get-Process -Id $RootPid -ErrorAction SilentlyContinue) {
    Stop-Process -Id $RootPid -Force -ErrorAction SilentlyContinue
  }
}

function Wait-NodePort([int]$Port, [int]$Seconds = 30) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

Write-Host 'MEOW MUSIC - update restart'
Write-Host ''

$bot = @(Get-BotProcesses)
if ($bot.Count -gt 0) {
  Write-Host ("Stopping MEOW MUSIC (PID {0})..." -f (($bot | ForEach-Object { $_.ProcessId }) -join ', '))

  $port = Get-InstancePort
  if ($port -and (Send-Restart $port)) {
    Write-Host 'Asked the bot to shut down cleanly, waiting for it...'
    for ($i = 0; $i -lt 40; $i++) {
      Start-Sleep -Milliseconds 500
      if (@(Get-BotProcesses).Count -eq 0) { break }
    }
  } else {
    Write-Host 'No clean shutdown channel available; stopping it directly.'
  }
} else {
  Write-Host 'MEOW MUSIC is not running.'
}

# Forced fallback (also cleans up any wrapper process left behind).
for ($round = 1; $round -le 3; $round++) {
  $left = @(Get-BotProcesses)
  if ($left.Count -eq 0) { break }
  foreach ($process in $left) {
    Write-Host ("  force stopping PID {0}" -f $process.ProcessId)
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 700
}

if (@(Get-BotProcesses).Count -gt 0) {
  Write-Host 'ERROR: MEOW MUSIC is still running; not starting a second copy.'
  exit 1
}

# --- NodeLink (local node only) --------------------------------------------
$nodeHost = Get-EnvValue 'NODE_HOST'
$isLocalNode = -not $nodeHost -or $nodeHost -in @('127.0.0.1', 'localhost', '::1')
if ($isLocalNode) {
  try {
    $nodePortValue = Get-EnvValue 'NODE_PORT'
    $nodePort = if ($nodePortValue) { [int]$nodePortValue } else { 3000 }
    $nodePath = Resolve-NodeLinkPath
    $masterPid = Get-NodeLinkMasterPid $nodePort $nodePath
    if ($masterPid) {
      Write-Host ("Stopping NodeLink (master PID {0}, port {1}) including its workers..." -f $masterPid, $nodePort)
      Stop-ProcessTree $masterPid
    } else {
      Write-Host 'NodeLink is not running (no master found).'
    }
    if ($nodePath) {
      Write-Host "Starting NodeLink from $nodePath..."
      Start-Process -FilePath 'node' `
        -ArgumentList '--dns-result-order=ipv4first', 'src/index.ts' `
        -WorkingDirectory $nodePath
      if (Wait-NodePort $nodePort) {
        Write-Host 'NodeLink is listening again.'
      } else {
        Write-Host "WARNING: NodeLink did not listen on port $nodePort within 30s; check its window."
      }
    } else {
      Write-Host 'WARNING: NodeLink folder not found (pass -NodeLinkPath); NodeLink not restarted.'
    }
  } catch {
    Write-Host "WARNING: NodeLink restart failed: $($_.Exception.Message)"
  }
} else {
  Write-Host "NODE_HOST is '$nodeHost' (remote node); leaving NodeLink alone."
}

if (Get-Supervisor) {
  Write-Host 'start.bat is running; it will restart the bot within a few seconds.'
  for ($i = 0; $i -lt 40; $i++) {
    if (@(Get-BotProcesses).Count -gt 0) {
      Write-Host 'MEOW MUSIC restarted.'
      exit 0
    }
    Start-Sleep -Milliseconds 500
  }
  Write-Host 'start.bat did not restart it in time; starting a fresh window.'
}

Write-Host 'Starting MEOW MUSIC...'
Start-Process -FilePath (Join-Path $root 'start.bat') -WorkingDirectory $root
Write-Host 'Done.'
exit 0
