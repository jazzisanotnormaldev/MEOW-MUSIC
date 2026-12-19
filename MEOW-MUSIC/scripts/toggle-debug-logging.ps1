<#
.SYNOPSIS
    Toggles the debug logging that costs audio responsiveness on slow disks.

.DESCRIPTION
    Three layers log heavily during playback:

      NodeLink  config.ts  logging.level      'debug' -> every player/REST action
      Bot       .env       NODELINK_TRACE     Aqualink logs every REST call + headers
      Bot       .env       PLAYBACK_DEBUG     [Trace] stacks on each play/stop/connect
                                              plus a [Beat] line per guild every 5s

    On a 5400rpm laptop disk this volume of console I/O can starve the Node event
    loop and produce audible gaps. Use -Mode quiet for an A/B test, then -Mode
    verbose to restore exactly what you had.

    Everything is backed up before being written. No application code is touched.

.PARAMETER Mode
    status  (default) only reports current values, changes nothing
    quiet             level 'info', NODELINK_TRACE=false, PLAYBACK_DEBUG=false
    verbose           level 'debug', NODELINK_TRACE=true, PLAYBACK_DEBUG=true

.PARAMETER BotPath
    Bot folder. Auto-detected when omitted.

.PARAMETER NodePath
    NodeLink folder. Defaults to D:\NODELINK when it exists.

.EXAMPLE
    .\toggle-debug-logging.ps1

.EXAMPLE
    .\toggle-debug-logging.ps1 -Mode quiet
#>
[CmdletBinding()]
param(
    [ValidateSet('status', 'quiet', 'verbose')]
    [string]$Mode = 'status',
    [string]$BotPath = '',
    [string]$NodePath = 'D:\NODELINK'
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$changed = 0

function Ok($m) { Write-Host "  $m" -ForegroundColor Green }
function Info($m) { Write-Host "  $m" -ForegroundColor DarkGray }
function Warn2($m) { Write-Host "  $m" -ForegroundColor Yellow }

# ---- locate folders --------------------------------------------------------
if (-not $BotPath) {
    $candidates = @()
    if ($PSScriptRoot) { $candidates += (Split-Path -Parent $PSScriptRoot) }
    $candidates += (Get-Location).Path
    $candidates += 'C:\Users\Administrator\Desktop\MEOW MUSIC\MEOW-MUSIC'
    $candidates += 'D:\MEOW MUSIC\MEOW-MUSIC'
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath (Join-Path $c 'index.ts'))) { $BotPath = $c; break }
    }
}
$botOk = $BotPath -and (Test-Path -LiteralPath (Join-Path $BotPath '.env'))
$nodeConfig = if ($NodePath) { Join-Path $NodePath 'config.ts' } else { '' }
$nodeOk = $nodeConfig -and (Test-Path -LiteralPath $nodeConfig)

Write-Host "Bot folder : $(if ($botOk) { $BotPath } else { '<not found>' })"
Write-Host "Node config: $(if ($nodeOk) { $nodeConfig } else { '<not found>' })"
Write-Host ''

# ---- read current values ---------------------------------------------------
function Get-LoggingLevel {
    if (-not $nodeOk) { return $null }
    $text = [IO.File]::ReadAllText($nodeConfig)
    $m = [regex]::Match($text, "(?s)logging\s*:\s*\{.*?\blevel\s*:\s*'([^']+)'")
    if ($m.Success) { return $m.Groups[1].Value }
    return $null
}

function Get-EnvValue([string]$name) {
    if (-not $botOk) { return $null }
    $line = Select-String -LiteralPath (Join-Path $BotPath '.env') -Pattern "^$name=(.*)$" | Select-Object -First 1
    if ($line) { return $line.Matches[0].Groups[1].Value.Trim() }
    return $null
}

Write-Host 'Current values'
Info ("NodeLink logging.level = " + (Get-LoggingLevel))
Info ("NODELINK_TRACE         = " + (Get-EnvValue 'NODELINK_TRACE'))
Info ("PLAYBACK_DEBUG         = " + (Get-EnvValue 'PLAYBACK_DEBUG'))
Write-Host ''

if ($Mode -eq 'status') {
    Write-Host 'Status only - nothing written.'
    Write-Host 'Run with -Mode quiet for the A/B test, -Mode verbose to restore.'
    exit 0
}

$wantLevel = if ($Mode -eq 'quiet') { 'info' } else { 'debug' }
$wantTrace = if ($Mode -eq 'quiet') { 'false' } else { 'true' }
$wantDebug = if ($Mode -eq 'quiet') { 'false' } else { 'true' }

# ---- NodeLink logging.level ------------------------------------------------
if ($nodeOk) {
    $text = [IO.File]::ReadAllText($nodeConfig)
    $m = [regex]::Match($text, "(?s)(logging\s*:\s*\{.*?\blevel\s*:\s*')([^']+)(')")
    if ($m.Success) {
        if ($m.Groups[2].Value -eq $wantLevel) {
            Ok "NodeLink logging.level already '$wantLevel'"
        } else {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
            Copy-Item -LiteralPath $nodeConfig -Destination "$nodeConfig.bak-$stamp"
            $updated = $text.Substring(0, $m.Groups[2].Index) + $wantLevel + $text.Substring($m.Groups[2].Index + $m.Groups[2].Length)
            [IO.File]::WriteAllText($nodeConfig, $updated, $utf8)
            Ok "NodeLink logging.level: '$($m.Groups[2].Value)' -> '$wantLevel'"
            $changed++
        }
    } else { Warn2 'Could not find logging.level in the Node config' }
} else { Warn2 'NodeLink config not found - skipped' }

# ---- bot .env --------------------------------------------------------------
if ($botOk) {
    $envPath = Join-Path $BotPath '.env'
    $lines = [IO.File]::ReadAllLines($envPath)
    $set = @{ 'NODELINK_TRACE' = $wantTrace; 'PLAYBACK_DEBUG' = $wantDebug }
    $touched = $false
    $out = @()
    foreach ($line in $lines) {
        $done = $false
        foreach ($key in $set.Keys) {
            if ($line -match "^$key=") {
                $replacement = "$key=$($set[$key])"
                if ($line -ne $replacement) { $touched = $true }
                $out += $replacement
                $done = $true
                break
            }
        }
        if (-not $done) { $out += $line }
    }
    foreach ($key in $set.Keys) {
        if (-not ($out | Where-Object { $_ -match "^$key=" })) {
            $out += "$key=$($set[$key])"
            $touched = $true
        }
    }

    if (-not $touched) {
        Ok '.env already at the requested values'
    } else {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        Copy-Item -LiteralPath $envPath -Destination "$envPath.bak-$stamp"
        [IO.File]::WriteAllText($envPath, (($out -join "`r`n") + "`r`n"), $utf8)
        Ok ".env updated: NODELINK_TRACE=$wantTrace PLAYBACK_DEBUG=$wantDebug"
        $changed++
    }
} else { Warn2 'Bot .env not found - skipped' }

# ---- verify ----------------------------------------------------------------
Write-Host ''
Write-Host 'Now'
Info ("NodeLink logging.level = " + (Get-LoggingLevel))
Info ("NODELINK_TRACE         = " + (Get-EnvValue 'NODELINK_TRACE'))
Info ("PLAYBACK_DEBUG         = " + (Get-EnvValue 'PLAYBACK_DEBUG'))
Write-Host ''
if ($changed -gt 0) {
    Write-Host "Restart NodeLink and the bot, then play the same song and compare." -ForegroundColor Cyan
    Write-Host "Undo with: .\toggle-debug-logging.ps1 -Mode verbose" -ForegroundColor Cyan
} else {
    Write-Host 'Nothing to change.'
}
