<#
.SYNOPSIS
    Sets NodeLink's `playback.maxPlaylistLength` (how many tracks one playlist
    load may return) and reports the value that will actually be used.

.DESCRIPTION
    The bot has no queue cap of its own — this single NodeLink value is what
    limits a `/play <playlist url>` load.

    NodeLink imports `config.ts` (or `config.js`) from its working directory and
    merges it over config.default.*, so the user config is the file that wins.
    This script patches ONLY `playback.maxPlaylistLength`, keeps a timestamped
    backup, and verifies the written value. It is idempotent.

    Practical ceilings on the current hardware (i5-8250U, 8 GB):
        100    default — ~1-3 s load
        300-500 recommended
        1000   works; needs the bot's node timeout raised (already 45 s)
        10000  not viable — the load exceeds the bot's REST timeout

.PARAMETER Path
    NodeLink config file. Auto-detected when omitted.

.PARAMETER Value
    New maxPlaylistLength. Default 1000.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\set-nodelink-playlist-limit.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\set-nodelink-playlist-limit.ps1 -Value 500
#>
param(
    [string]$Path,
    [int]$Value = 1000
)

$ErrorActionPreference = 'Stop'

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "    $msg" -ForegroundColor Green }
function Write-Warn2($msg) { Write-Host "    $msg" -ForegroundColor Yellow }

if ($Value -lt 1) { throw "Value must be >= 1 (got $Value)." }

# ---- 1. Locate the config NodeLink actually loads ---------------------------
if (-not $Path) {
    $candidates = @(
        (Join-Path (Split-Path $PSScriptRoot -Parent) 'NODELINK\config.ts'),
        (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'NODELINK\config.ts'),
        (Join-Path (Split-Path $PSScriptRoot -Parent) 'config.ts'),
        'D:\NODELINK\config.ts'
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) {
            # Skip the bot's own config files.
            if ((Split-Path $candidate -Parent) -match 'MEOW-MUSIC$') { continue }
            $Path = $candidate
            break
        }
    }
}

if (-not $Path -or -not (Test-Path -LiteralPath $Path)) {
    Write-Host "NodeLink config.ts not found." -ForegroundColor Red
    Write-Host "Pass it explicitly: -Path 'C:\path\to\NODELINK\config.ts'" -ForegroundColor Yellow
    exit 1
}

$Path = (Resolve-Path -LiteralPath $Path).Path
Write-Step "Config: $Path"

$text = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)

# ---- 2. Report every maxPlaylistLength on disk (siblings included) ----------
Write-Step 'Current values'
$dir = Split-Path $Path -Parent
Get-ChildItem -LiteralPath $dir -Filter 'config*.ts' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notlike '*.bak*' } |
    ForEach-Object {
        $hit = Select-String -LiteralPath $_.FullName -Pattern 'maxPlaylistLength\s*:\s*(\d+)' |
            Select-Object -First 1
        $shown = if ($hit) { $hit.Matches[0].Groups[1].Value } else { '(not set)' }
        $mark = if ($_.FullName -eq $Path) { ' <- used' } else { '' }
        Write-Host ("    {0,-24} {1}{2}" -f $_.Name, $shown, $mark)
    }

# ---- 3. Patch only playback.maxPlaylistLength ------------------------------
$linePattern = '(?m)^([ \t]*)maxPlaylistLength[ \t]*:[ \t]*\d+[ \t]*,?[ \t]*$'

if ($text -match $linePattern) {
    $text = [regex]::Replace(
        $text,
        $linePattern,
        { param($m) "$($m.Groups[1].Value)maxPlaylistLength: $Value," },
        1
    )
    Write-Ok "Replaced existing maxPlaylistLength with $Value."
}
elseif ($text -match '(?m)^([ \t]*)playback[ \t]*:[ \t]*\{[ \t]*$') {
    $indent = $Matches[1]
    $text = [regex]::Replace(
        $text,
        '(?m)^([ \t]*)playback[ \t]*:[ \t]*\{[ \t]*$',
        { param($m) "$($m.Groups[1].Value)playback: {$([Environment]::NewLine)$($m.Groups[1].Value)  maxPlaylistLength: $Value," },
        1
    )
    Write-Ok "Added maxPlaylistLength: $Value to the playback block."
}
elseif ($text -match '(?m)^([ \t]*)playback[ \t]*:[ \t]*\{\s*\}[ \t]*,?[ \t]*$') {
    $text = [regex]::Replace(
        $text,
        '(?m)^([ \t]*)playback[ \t]*:[ \t]*\{\s*\}[ \t]*,?[ \t]*$',
        { param($m) "$($m.Groups[1].Value)playback: {$([Environment]::NewLine)$($m.Groups[1].Value)  maxPlaylistLength: $Value$([Environment]::NewLine)$($m.Groups[1].Value)}," },
        1
    )
    Write-Ok "Expanded the empty playback block with maxPlaylistLength: $Value."
}
else {
    Write-Host 'No playback block found in this config.' -ForegroundColor Red
    Write-Host 'Add one manually:  playback: { maxPlaylistLength: ' -NoNewline
    Write-Host "$Value }" -NoNewline
    Write-Host '' -ForegroundColor Red
    exit 1
}

# ---- 4. Write with a timestamped backup ------------------------------------
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = "$Path.bak-$stamp"
Copy-Item -LiteralPath $Path -Destination $backup -Force
Write-Step "Backup: $(Split-Path $backup -Leaf)"

[IO.File]::WriteAllText($Path, $text, (New-Object Text.UTF8Encoding($false)))

# ---- 5. Verify what is now on disk -----------------------------------------
$after = Select-String -LiteralPath $Path -Pattern 'maxPlaylistLength\s*:\s*(\d+)' | Select-Object -First 1
if (-not $after) {
    Write-Host 'verification failed: key missing after write' -ForegroundColor Red
    exit 1
}

$written = [int]$after.Matches[0].Groups[1].Value
$count = (Select-String -LiteralPath $Path -Pattern 'maxPlaylistLength' -AllMatches).Matches.Count

Write-Step 'Result'
Write-Host ("    maxPlaylistLength = {0} (line {1})" -f $written, $after.LineNumber)
if ($count -ne 1) { Write-Warn2 "key appears $count times - check the file by hand" }

if ($written -ne $Value) {
    Write-Host "RESULT: FAILED (wrote $written, expected $Value)" -ForegroundColor Red
    exit 1
}

Write-Host 'RESULT: OK' -ForegroundColor Green
Write-Host ''
Write-Host 'Next:' -ForegroundColor Cyan
Write-Host '  1. Restart NodeLink (it reads config.ts only at startup).'
Write-Host '  2. /play a large playlist and confirm the "N tracks" count in the reply.'
Write-Host '  3. If loads fail with "Request timeout", lower Value or raise the'
Write-Host '     bot node timeout (index.ts, currently 45000 ms).'
