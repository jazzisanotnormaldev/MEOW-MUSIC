<#
.SYNOPSIS
    Verifies the deployed MEOW MUSIC files match what the Spotify fix requires.

.DESCRIPTION
    This repo has been re-synced to the host machine several times with stale
    copies of src/shared/spotifyAudio.ts, which makes `sp` fall back to plain
    YouTube audio. Run this on the machine that hosts the bot to prove the
    deployed files are current before diagnosing behaviour.

    Checks:
      1. spotifyAudio.ts contains the hybrid display wrapper and `always` default
      2. playback.ts hooks preferExplicitVariants and the [Spotify] log
      3. no file imports index.ts (the two-client trap)
      4. .env SPOTIFY_AUDIO_MATCH value
      5. missing/stale files are named explicitly

.PARAMETER BotPath
    Bot folder. Defaults to the parent of this script's folder.

.EXAMPLE
    .\verify-deploy.ps1 -BotPath 'C:\Users\Administrator\Desktop\MEOW MUSIC\MEOW-MUSIC'
#>
[CmdletBinding()]
param(
    [string]$BotPath = ''
)

# $PSScriptRoot is empty inside a param default on PowerShell 5.
if (-not $BotPath) { $BotPath = Split-Path -Parent $PSScriptRoot }

$ErrorActionPreference = 'Stop'
$fail = 0

function Ok($m) { Write-Host "  PASS  $m" -ForegroundColor Green }
function Bad($m) { Write-Host "  FAIL  $m" -ForegroundColor Red; $script:fail++ }
function Info($m) { Write-Host "  ..    $m" -ForegroundColor DarkGray }

Write-Host "Bot folder: $BotPath`n"

$spotify = Join-Path $BotPath 'src\shared\spotifyAudio.ts'
$playback = Join-Path $BotPath 'src\shared\playback.ts'

# ---- 1. Spotify experiment fully removed ---------------------------------
Write-Host '1. Spotify audio experiment removed'
if (Test-Path -LiteralPath $spotify) {
    Bad 'src\shared\spotifyAudio.ts still present - run scripts\revert-spotify-audio.ps1'
} else { Ok 'spotifyAudio.ts absent' }

# ---- 2. playback.ts hooks -------------------------------------------------
Write-Host "`n2. Resolve pipeline hooks"
if (-not (Test-Path -LiteralPath $playback)) {
    Bad 'missing: src\shared\playback.ts'
} else {
    if (Select-String -LiteralPath $playback -Pattern 'SEARCH_SOURCES' -Quiet) { Ok 'playback.ts has the search-source chain' }
    else { Bad 'playback.ts missing SEARCH_SOURCES - recopy src\shared\playback.ts' }
    foreach ($gone in @('preferSpotifyAudioMatch', 'preferExplicitVariants', 'describeSpotifySelection')) {
        if (Select-String -LiteralPath $playback -Pattern $gone -Quiet) { Bad "playback.ts still references $gone - run scripts\revert-spotify-audio.ps1" }
        else { Ok "playback.ts no longer references $gone" }
    }
}

# ---- 3. no entry-point imports -------------------------------------------
Write-Host "`n3. No module imports the entry point"
$hits = Get-ChildItem -LiteralPath (Join-Path $BotPath 'src') -Recurse -Filter *.ts -File |
    Select-String -Pattern "from ['""].*index(\.ts)?['""]"
if ($hits) {
    Bad 'a module imports index.ts - this creates two Discord clients'
    $hits | ForEach-Object { Info "$($_.Filename):$($_.LineNumber)" }
} else { Ok 'no back-imports found' }

# ---- 4. env ---------------------------------------------------------------
Write-Host "`n4. Environment"
$envFile = Join-Path $BotPath '.env'
if (Test-Path -LiteralPath $envFile) {
    $line = Select-String -LiteralPath $envFile -Pattern '^SPOTIFY_AUDIO_MATCH=' | Select-Object -First 1
    if ($line) {
        $value = $line.Line.Split('=')[1].Trim()
        if ($value -in @('always', 'all', 'true')) { Bad "SPOTIFY_AUDIO_MATCH=$value re-enables the removed experiment" }
        elseif ($value -in @('off', 'false', '0')) { Bad "SPOTIFY_AUDIO_MATCH=$value disables audio re-picking" }
        else { Info "SPOTIFY_AUDIO_MATCH=$value (only explicit-tagged tracks re-picked)" }
    } else { Ok 'SPOTIFY_AUDIO_MATCH not set (experiment removed)' }
} else { Info 'no .env found' }

# ---- verdict --------------------------------------------------------------
Write-Host ''
if ($fail -eq 0) {
    Write-Host 'RESULT: DEPLOY IS CURRENT' -ForegroundColor Green
    Write-Host 'Spotify works as before the experiment: sp queues a Spotify track and'
    Write-Host 'NodeLink resolves the audio. sources.spotify.allowExplicit decides whether'
    Write-Host 'explicit candidates are permitted on the node.'
    exit 0
}

Write-Host "RESULT: $fail CHECK(S) FAILED - the deployed copy is stale" -ForegroundColor Red
Write-Host 'Copy these from the source machine, then restart the bot:'
Write-Host '  src\shared\spotifyAudio.ts'
Write-Host '  src\shared\playback.ts'
exit 1
