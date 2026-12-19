<#
.SYNOPSIS
    Sets NodeLink's Spotify `allowExplicit` flag and reports which config file wins.

.DESCRIPTION
    NodeLink merges a user config (config.ts / config.js) over its base config
    (config.default.ts / config.default.js), then applies NODELINK_* env vars.
    Editing the base file while a user config exists has no effect.

    This script locates the file that is actually loaded, patches ONLY the
    `sources.spotify.allowExplicit` value, backs the file up first, and verifies
    the result. Other sources (applemusic, deezer, yandex, ...) are untouched.

    allowExplicit:
      true  -> explicit (uncensored) audio is allowed  <- hear the swear words
      false -> NodeLink prefers a non-explicit stream (censored audio)

.PARAMETER NodeLinkPath
    Path to the NodeLink installation folder (the one containing config.default.ts).

.PARAMETER Value
    true or false. Defaults to true.

.PARAMETER DryRun
    Show what would change without writing anything.

.EXAMPLE
    .\fix-nodelink-allowexplicit.ps1 -NodeLinkPath C:\NodeLink

.EXAMPLE
    .\fix-nodelink-allowexplicit.ps1 -NodeLinkPath C:\NodeLink -Value false -DryRun
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$NodeLinkPath,

    [ValidateSet('true', 'false')]
    [string]$Value = 'true',

    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "    $msg" -ForegroundColor Green }
function Write-Warn2($msg) { Write-Host "    $msg" -ForegroundColor Yellow }

if (-not (Test-Path -LiteralPath $NodeLinkPath)) {
    throw "NodeLink path not found: $NodeLinkPath"
}

$root = (Resolve-Path -LiteralPath $NodeLinkPath).Path
Write-Step "NodeLink folder: $root"

# ---- 1. Decide which file is actually loaded -------------------------------
# Mirrors src/bootstrap/config.ts: config.ts -> config.js -> (base) config.default.ts -> config.default.js
$userCandidates = @('config.ts', 'config.js')
$baseCandidates = @('config.default.ts', 'config.default.js')

$userFile = $null
foreach ($name in $userCandidates) {
    $p = Join-Path $root $name
    if (Test-Path -LiteralPath $p) { $userFile = $p; break }
}

$baseFile = $null
foreach ($name in $baseCandidates) {
    $p = Join-Path $root $name
    if (Test-Path -LiteralPath $p) { $baseFile = $p; break }
}

if (-not $baseFile) {
    throw "No config.default.ts / config.default.js found in $root - is this the NodeLink folder?"
}

$target = if ($userFile) { $userFile } else { $baseFile }
Write-Step "Winning config file: $(Split-Path -Leaf $target)"
if ($userFile) {
    Write-Ok "A user config exists, so it overrides $(Split-Path -Leaf $baseFile)."
} else {
    Write-Warn2 "No user config found; the base file is used directly."
}

# ---- 2. Show every allowExplicit currently on disk -------------------------
Write-Step "Scanning every config file in the NodeLink folder"
$allConfigs = Get-ChildItem -LiteralPath $root -Filter 'config*.js' -File -ErrorAction SilentlyContinue
$allConfigs += Get-ChildItem -LiteralPath $root -Filter 'config*.ts' -File -ErrorAction SilentlyContinue
$foundAny = $false
foreach ($f in $allConfigs | Sort-Object Name) {
    $hits = Select-String -LiteralPath $f.FullName -Pattern 'allowExplicit\s*:\s*(true|false)' -ErrorAction SilentlyContinue
    if (-not $hits) { continue }
    foreach ($h in $hits) {
        $winner = if ($f.FullName -eq $target) { '  <-- WINNING FILE' } else { '' }
        $colour = if ($h.Line -match 'false') { 'Yellow' } else { 'Green' }
        Write-Host ("    {0}:{1}  {2}{3}" -f $f.Name, $h.LineNumber, $h.Line.Trim(), $winner) -ForegroundColor $colour
        $foundAny = $true
    }
}
if (-not $foundAny) { Write-Warn2 "No allowExplicit entries found in any config file." }

# Any compiled/copied config elsewhere would silently win if NodeLink is started
# from a different working directory.
$strayOutside = Get-ChildItem -LiteralPath $root -Recurse -Filter 'config*.js' -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\node_modules\\' -and $_.DirectoryName -ne $root }
if ($strayOutside) {
    Write-Warn2 "Other config files exist in subfolders - NodeLink loads config from its WORKING DIRECTORY:"
    foreach ($s in $strayOutside) { Write-Warn2 ("    " + $s.FullName.Replace($root, '.')) }
}

# ---- 3. Patch only sources.spotify.allowExplicit ---------------------------
$content = Get-Content -LiteralPath $target
$changed = $false
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Find-LineIndex {
    param([string[]]$Lines, [string]$Pattern, [int]$Start = 0)
    for ($i = $Start; $i -lt $Lines.Count; $i++) {
        if ($Lines[$i] -match $Pattern) { return $i }
    }
    return -1
}

# Expands "key: { a: 1, b: 2 }," into indented multi-line form.
function Expand-SingleLineBlock {
    param([string]$Line)
    if ($Line -notmatch '^(\s*)([A-Za-z0-9_]+)\s*:\s*\{\s*(.*?)\s*\}\s*(,?)\s*$') { return $null }
    $indent = $Matches[1]
    $key = $Matches[2]
    $inner = $Matches[3]
    $comma = $Matches[4]
    $childIndent = $indent + '  '

    $out = @("$indent" + "$key" + ": {")
    if ($inner) {
        $parts = $inner -split ',(?![^{]*\})' | Where-Object { $_.Trim() }
        $propLines = @()
        foreach ($part in $parts) { $propLines += "$childIndent" + $part.Trim() }
        for ($i = 0; $i -lt $propLines.Count; $i++) {
            if ($i -lt $propLines.Count - 1) { $propLines[$i] = $propLines[$i] + ',' }
        }
        $out += $propLines
    }
    $out += "$indent" + "}" + $comma
    return $out
}

$sourcesIdx = Find-LineIndex -Lines $content -Pattern '^\s{2}sources\s*:\s*\{'

# --- Case D: a single-line sources block -> expand it first -----------------
if ($sourcesIdx -ge 0 -and $content[$sourcesIdx] -match '\}\s*,?\s*$') {
    $expanded = Expand-SingleLineBlock -Line $content[$sourcesIdx]
    if (-not $expanded) { throw "Could not parse the sources block in $target" }
    $content = @(
        $content[0..($sourcesIdx - 1)]
        $expanded
        $content[($sourcesIdx + 1)..($content.Count - 1)]
    )
    $changed = $true
    Write-Ok "expanded the single-line sources block to multi-line"
    $sourcesIdx = Find-LineIndex -Lines $content -Pattern '^\s{2}sources\s*:\s*\{'
}

$spotifyIdx = -1
if ($sourcesIdx -ge 0) {
    $spotifyIdx = Find-LineIndex -Lines $content -Pattern '^\s{4}spotify\s*:\s*\{' -Start $sourcesIdx
}

# --- Case E: no sources block at all -> append a minimal one ----------------
if ($sourcesIdx -lt 0) {
    $lastBrace = -1
    for ($i = $content.Count - 1; $i -ge 0; $i--) {
        if ($content[$i] -match '^\s*\}\s*;?\s*$') { $lastBrace = $i; break }
    }
    if ($lastBrace -lt 0) { throw "Could not find the end of the config object in $target" }
    # The property before the closing brace needs a trailing comma.
    $prevRaw = $content[$lastBrace - 1]
    $prevTrim = $prevRaw.TrimEnd()
    if ($prevTrim -and $prevTrim -notmatch ',\s*$' -and $prevTrim -notmatch '\{\s*$') {
        $content[$lastBrace - 1] = $prevTrim + ','
    }
    $block = @(
        '  sources: {',
        '    spotify: {',
        "      allowExplicit: $Value",
        '    }',
        '  },'
    )
    $content = @(
        $content[0..($lastBrace - 1)]
        $block
        $content[$lastBrace..($content.Count - 1)]
    )
    $changed = $true
    Write-Ok "added a minimal sources.spotify block with allowExplicit: $Value"

# --- Case C: sources exists but has no spotify block -> insert it -----------
} elseif ($spotifyIdx -lt 0) {
    $block = @(
        '    spotify: {',
        "      allowExplicit: $Value",
        '    },'
    )
    $content = @(
        $content[0..$sourcesIdx]
        $block
        $content[($sourcesIdx + 1)..($content.Count - 1)]
    )
    $changed = $true
    Write-Ok "inserted a spotify block with allowExplicit: $Value into sources"
    $spotifyIdx = Find-LineIndex -Lines $content -Pattern '^\s{4}spotify\s*:\s*\{' -Start $sourcesIdx

# --- Case B: spotify block is single-line -> expand it ----------------------
} elseif ($content[$spotifyIdx] -match '\}\s*,?\s*$') {
    $expanded = Expand-SingleLineBlock -Line $content[$spotifyIdx]
    if (-not $expanded) { throw "Could not parse the spotify block in $target" }
    $content = @(
        $content[0..($spotifyIdx - 1)]
        $expanded
        $content[($spotifyIdx + 1)..($content.Count - 1)]
    )
    $changed = $true
    Write-Ok "expanded the single-line spotify block to multi-line"
    $spotifyIdx = Find-LineIndex -Lines $content -Pattern '^\s{4}spotify\s*:\s*\{' -Start $sourcesIdx
}

# --- Case A / B: set or insert allowExplicit inside the spotify block -------
if ($spotifyIdx -ge 0) {
    # Determine the indentation of the block's closing brace by depth scan.
    $depth = 0
    $closeIdx = -1
    for ($i = $spotifyIdx; $i -lt $content.Count; $i++) {
        $depth += ([regex]::Matches($content[$i], '\{')).Count
        $depth -= ([regex]::Matches($content[$i], '\}')).Count
        if ($depth -le 0 -and $i -gt $spotifyIdx) { $closeIdx = $i; break }
    }

    $scanEnd = if ($closeIdx -ge 0) { $closeIdx } else { [Math]::Min($spotifyIdx + 40, $content.Count - 1) }
    $keyIdx = -1
    for ($i = $spotifyIdx + 1; $i -le $scanEnd; $i++) {
        if ($content[$i] -match 'allowExplicit\s*:\s*(true|false)') { $keyIdx = $i; break }
    }

    if ($keyIdx -ge 0) {
        $newLine = $content[$keyIdx] -replace 'allowExplicit\s*:\s*(true|false)', "allowExplicit: $Value"
        if ($newLine -ne $content[$keyIdx]) {
            $content[$keyIdx] = $newLine
            $changed = $true
        }
        Write-Ok ("set spotify allowExplicit at line {0}: {1}" -f ($keyIdx + 1), $content[$keyIdx].Trim())
    } elseif ($closeIdx -ge 0) {
        $propIndent = $content[$spotifyIdx] -replace '^(\s*).*$', '$1'
        $propIndent = $propIndent + '  '
        $insertAt = $closeIdx
        $prevIsEmpty = -not $content[$insertAt - 1].Trim()
        $lastBefore = $content[$insertAt - 1].TrimEnd()
        if (-not $prevIsEmpty -and $lastBefore -notmatch ',\s*$') {
            $content[$insertAt - 1] = $lastBefore + ','
        }
        $content = @(
            $content[0..($insertAt - 1)]
            "$propIndent" + "allowExplicit: $Value"
            $content[$insertAt..($content.Count - 1)]
        )
        $changed = $true
        Write-Ok ("inserted spotify allowExplicit at line {0}" -f ($insertAt + 1))
    }
}

# ---- 4. Write (with backup) and verify ------------------------------------
if (-not $changed) {
    Write-Ok "Already allowExplicit: $Value - nothing to do."
} elseif ($DryRun) {
    Write-Warn2 "DryRun: no files were written."
} else {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backup = "$target.bak-$stamp"
    Copy-Item -LiteralPath $target -Destination $backup
    Write-Ok "backup: $(Split-Path -Leaf $backup)"

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($target, $content, $utf8NoBom)
    Write-Ok "wrote $(Split-Path -Leaf $target)"
}

# ---- 5. Re-read the file to confirm what is now on disk --------------------
Write-Step "Verification"

function Get-AllowExplicitBySource {
    param([string]$Path)
    $lines = Get-Content -LiteralPath $Path
    $inSources = $false
    $source = $(if ($true) { '?' } else { '?' })
    $result = @()

    foreach ($line in $lines) {
        if ($line -match '^\s{2}sources\s*:\s*\{') { $inSources = $true; continue }
        if (-not $inSources) { continue }
        # Leaving the sources block entirely.
        if ($line -match '^\s{2}\},?\s*$') { $inSources = $false; continue }
        # A source block opens at 4-space indentation.
        if ($line -match '^\s{4}([A-Za-z0-9_]+)\s*:\s*\{') {
            $source = $Matches[1]
            continue
        }
        if ($line -match 'allowExplicit\s*:\s*(true|false)') {
            $result += [pscustomobject]@{ Source = $source; Value = $Matches[1] }
        }
    }
    return $result
}

$perSource = Get-AllowExplicitBySource -Path $target

if ($perSource.Count -eq 0) {
    Write-Warn2 "No allowExplicit entries found under sources in $(Split-Path -Leaf $target)"
} else {
    foreach ($entry in $perSource) {
        $colour = if ($entry.Value -eq $Value) { 'Green' } else { 'DarkGray' }
        Write-Host ("    sources.{0}.allowExplicit = {1}" -f $entry.Source, $entry.Value) -ForegroundColor $colour
    }
}

$spotifyRow = $perSource | Where-Object { $_.Source -eq 'spotify' } | Select-Object -First 1
if (-not $spotifyRow) {
    Write-Warn2 "Could not find sources.spotify.allowExplicit in the winning file."
} elseif ($spotifyRow.Value -eq $Value) {
    Write-Ok "sources.spotify.allowExplicit is now '$Value' in $(Split-Path -Leaf $target)."
} else {
    Write-Warn2 "sources.spotify.allowExplicit is still '$($spotifyRow.Value)' - expected '$Value'."
}

$otherSources = $perSource | Where-Object { $_.Source -ne 'spotify' }
if ($otherSources) {
    Write-Ok ("Other sources left unchanged: " + (($otherSources | ForEach-Object { "$($_.Source)=$($_.Value)" }) -join ', '))
}

# ---- 6. Env overrides can still win ---------------------------------------
$envFile = Join-Path $root '.env'
if (Test-Path -LiteralPath $envFile) {
    $envHits = Select-String -LiteralPath $envFile -Pattern 'NODELINK' -ErrorAction SilentlyContinue
    if ($envHits) {
        Write-Warn2 "NODELINK_* entries exist in .env and are applied AFTER config merge:"
        foreach ($h in $envHits) { Write-Warn2 ("  " + $h.Line.Trim()) }
    }
}

Write-Step "Next steps"
Write-Host "    1. Stop NodeLink."
Write-Host "    2. Start it again from the NodeLink folder (when no guild is playing):"
Write-Host "         node --dns-result-order=ipv4first src/index.ts"
Write-Host "    3. In the startup log confirm: 'Loaded configuration from $(Split-Path -Leaf $target)'"
Write-Host "       (or 'No custom config.ts found' when the base file is used)."
Write-Host "    4. Play an explicit track and listen - it should be the uncensored upload."
Write-Host ""
Write-Host "    Note: '?explicit=true' in the track URL is expected; it marks the SOURCE"
Write-Host "          Spotify track and does not mean the audio is censored."
