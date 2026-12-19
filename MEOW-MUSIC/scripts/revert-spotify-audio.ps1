<#
.SYNOPSIS
    Removes the Spotify audio re-matching experiment and restores the plain
    resolve path.

.DESCRIPTION
    The Spotify audio-matching module (src/shared/spotifyAudio.ts) caused two
    problems on the host machine:

      * extra YouTube searches on every Spotify play -> audible lag
      * it never actually produced Spotify-sourced audio (NodeLink always
        streamed a YouTube upload), so `sp` still showed YouTube

    It is reverted. This script:

      1. writes the restored src/shared/playback.ts (shipped inline)
      2. deletes src/shared/spotifyAudio.ts if present
      3. removes SPOTIFY_AUDIO_MATCH from .env
      4. verifies the result

    Spotify playback keeps working exactly as before the experiment: NodeLink
    resolves the Spotify track to an audio stream itself.

.EXAMPLE
    .\revert-spotify-audio.ps1
#>
[CmdletBinding()]
param(
    [string]$BotPath = ''
)

$ErrorActionPreference = 'Stop'

if (-not $BotPath) {
    $candidates = @()
    if ($PSScriptRoot) { $candidates += (Split-Path -Parent $PSScriptRoot) }
    $candidates += (Get-Location).Path
    $candidates += 'C:\Users\Administrator\Desktop\MEOW MUSIC\MEOW-MUSIC'
    $candidates += 'D:\MEOW MUSIC\MEOW-MUSIC'
    $candidates += "$env:USERPROFILE\Desktop\MEOW MUSIC\MEOW-MUSIC"
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath (Join-Path $c 'index.ts'))) { $BotPath = $c; break }
    }
}
if (-not $BotPath -or -not (Test-Path -LiteralPath (Join-Path $BotPath 'index.ts'))) {
    Write-Host 'Could not find the bot folder. Re-run with -BotPath.' -ForegroundColor Red
    exit 1
}
$BotPath = (Resolve-Path -LiteralPath $BotPath).Path
Write-Host "Bot folder: $BotPath"
Write-Host ''

$content = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(@(
    "aW1wb3J0IHsgbHJ1IH0gZnJvbSAndGlueS1scnUnCmltcG9ydCB7IGdldEVycm9yQ29kZSwgZ2V0TWVtYmVyVm9pY2VTdGF0ZSB9IGZyb20gJy4uL3V0aWxz",
    "L2ludGVyYWN0aW9ucy50cycKaW1wb3J0IHR5cGUgewogIEFxdWFDbGllbnRMaWtlLAogIEludGVyYWN0aW9uTGlrZSwKICBQbGF5ZXJMaWtlLAogIFVzZXJM",
    "aWtlCn0gZnJvbSAnLi9oZWxwZXJUeXBlcy50cycKaW1wb3J0IHsgZW5zdXJlQXF1YUluaXRpYWxpemVkLCBnZXRPckNyZWF0ZVBsYXllciB9IGZyb20gJy4v",
    "cGxheWVyLnRzJwppbXBvcnQgeyB3aXRoVGltZW91dCB9IGZyb20gJy4vdXRpbHMudHMnCmltcG9ydCB7IGF1dGhvcml6ZVZvaWNlQ29udHJvbCB9IGZyb20g",
    "Jy4vdm9pY2VBdXRob3JpemF0aW9uLnRzJwoKLy8gQ2FjaGUgcmVjZW50IE5vZGVMaW5rIHJlc29sdmUgcmVzdWx0cyB0byBhdm9pZCBkb3VibGUtcmVzb2x2",
    "aW5nCi8vIChhdXRvY29tcGxldGUgKyBhY3R1YWwgcGxheSBvZnRlbiByZXNvbHZlIHRoZSBzYW1lIHF1ZXJ5KQpjb25zdCBSRVNPTFZFX0NBQ0hFID0gbHJ1",
    "PHsKICB0cmFja3M6IHVua25vd25bXQogIGxvYWRUeXBlOiBzdHJpbmcKICByZXN1bHQ6IHVua25vd24KfT4oNTAsIDMwXzAwMCkgLy8gNTAgcXVlcmllcywg",
    "MzBzIFRUTAoKY29uc3QgdHJhY2VWb2ljZSA9ICguLi5hcmdzOiB1bmtub3duW10pID0+IHsKICBpZiAoKHByb2Nlc3MuZW52Lk5PREVMSU5LX1RSQUNFID8/",
    "IHByb2Nlc3MuZW52LkFRVUFMSU5LX1RSQUNFKSA9PT0gJ3RydWUnKQogICAgY29uc29sZS5sb2coJ1tWb2ljZV0nLCAuLi5hcmdzKQp9Cgp0eXBlIFZvaWNl",
    "Q29udGV4dExpa2UgPSB7CiAgZ3VpbGRJZD86IHN0cmluZyB8IG51bGwgfCB1bmRlZmluZWQKICBjaGFubmVsSWQ/OiBzdHJpbmcgfCBudWxsIHwgdW5kZWZp",
    "bmVkCiAgbWVtYmVyPzogSW50ZXJhY3Rpb25MaWtlWydtZW1iZXInXQogIGNsaWVudDogQXF1YUNsaWVudExpa2UKfQoKdHlwZSBSZXNvbHZlQW5kUXVldWVP",
    "cHRpb25zID0gewogIGNsaWVudDogQXF1YUNsaWVudExpa2UKICBwbGF5ZXI6IFBsYXllckxpa2UKICBxdWVyeTogc3RyaW5nCiAgcmVxdWVzdGVyOiBVc2Vy",
    "TGlrZQogIHNvdXJjZT86IHN0cmluZwp9CgpleHBvcnQgY29uc3QgZ2V0UGxheWVyVm9pY2VDaGFubmVsSWQgPSAocGxheWVyOiBQbGF5ZXJMaWtlKTogc3Ry",
    "aW5nIHwgbnVsbCA9PgogIHBsYXllcj8udm9pY2VDaGFubmVsIHx8IHBsYXllcj8uX2xhc3RWb2ljZUNoYW5uZWwgfHwgbnVsbAoKZXhwb3J0IGNvbnN0IGVu",
    "c3VyZVBsYXllckZvclZvaWNlID0gYXN5bmMgKAogIGN0eDogVm9pY2VDb250ZXh0TGlrZSwKICB0ZXh0Q2hhbm5lbCA9IGN0eC5jaGFubmVsSWQgfHwgbnVs",
    "bAopOiBQcm9taXNlPFBsYXllckxpa2UgfCBudWxsPiA9PiB7CiAgY29uc3QgZ3VpbGRJZCA9IGN0eC5ndWlsZElkCiAgaWYgKCFndWlsZElkKSByZXR1cm4g",
    "bnVsbAogIGNvbnN0IHZvaWNlU3RhdGUgPSBhd2FpdCBnZXRNZW1iZXJWb2ljZVN0YXRlKGN0eCkKICBjb25zdCB2b2ljZUNoYW5uZWxJZCA9IHZvaWNlU3Rh",
    "dGU/LmNoYW5uZWxJZAogIHRyYWNlVm9pY2UoJ2pvaW4gcmVxdWVzdCcsIHsKICAgIGd1aWxkSWQsCiAgICB2b2ljZUNoYW5uZWxJZCwKICAgIHRleHRDaGFu",
    "bmVsCiAgfSkKICBpZiAoIXZvaWNlQ2hhbm5lbElkKSByZXR1cm4gbnVsbAoKICBjb25zdCBhcXVhUmVhZHkgPSBhd2FpdCBlbnN1cmVBcXVhSW5pdGlhbGl6",
    "ZWQoY3R4LmNsaWVudCkKICBpZiAoIWFxdWFSZWFkeSkgewogICAgdGhyb3cgbmV3IEVycm9yKAogICAgICAnTm9kZUxpbmsgaXMgbm90IGNvbm5lY3RlZCB5",
    "ZXQuIFBsZWFzZSB0cnkgYWdhaW4gaW4gYSBtb21lbnQuJwogICAgKQogIH0KCiAgY29uc3QgcGxheWVyID0KICAgIGdldE9yQ3JlYXRlUGxheWVyKGN0eC5j",
    "bGllbnQsIHsKICAgICAgZ3VpbGRJZCwKICAgICAgdm9pY2VDaGFubmVsOiB2b2ljZUNoYW5uZWxJZCwKICAgICAgdGV4dENoYW5uZWwKICAgIH0pID8/IG51",
    "bGwKCiAgdHJhY2VWb2ljZSgnam9pbiByZXN1bHQnLCB7CiAgICBndWlsZElkLAogICAgcGxheWVyR3VpbGQ6IHBsYXllcj8uZ3VpbGRJZCwKICAgIHBsYXll",
    "ckNoYW5uZWw6IHBsYXllcj8udm9pY2VDaGFubmVsLAogICAgZGVzdHJveWVkOiBwbGF5ZXI/LmRlc3Ryb3llZAogIH0pCgogIC8vIEhhcmQgaXNvbGF0aW9u",
    "OiBhIHBsYXllciBiZWxvbmdpbmcgdG8gYW5vdGhlciBndWlsZCBtdXN0IG5ldmVyIGJlIHVzZWQuCiAgaWYgKHBsYXllcj8uZ3VpbGRJZCAmJiBTdHJpbmco",
    "cGxheWVyLmd1aWxkSWQpICE9PSBTdHJpbmcoZ3VpbGRJZCkpIHsKICAgIGNvbnNvbGUuZXJyb3IoCiAgICAgIGBbVm9pY2VdIHJlZnVzaW5nIGNyb3NzLWd1",
    "aWxkIHBsYXllcjogcmVxdWVzdGVkICR7Z3VpbGRJZH0sIGdvdCAke3BsYXllci5ndWlsZElkfWAKICAgICkKICAgIHJldHVybiBudWxsCiAgfQoKICByZXR1",
    "cm4gcGxheWVyCn0KCi8qKgogKiBQcmVmZXJlbmNlIG9yZGVyIGZvciB0ZXh0IHNlYXJjaGVzLgogKgogKiBZb3VUdWJlIGZpcnN0OiB0aGUgYm90IHRoZW4g",
    "cXVldWVzIGEgWW91VHViZSB0cmFjayBpdCBzZWxlY3RlZCBpdHNlbGYgd2l0aAogKiBgcmFua1NlYXJjaFRyYWNrc2AuIFNwb3RpZnkgc3RheXMgYXZhaWxh",
    "YmxlIGFzIGFuIGV4cGxpY2l0IGNob2ljZSAoYHNwYCksIGJ1dAogKiBhIFNwb3RpZnkgcmVzdWx0IGlzIG1ldGFkYXRhIG9ubHkg4oCUIE5vZGVMaW5rIG11",
    "c3QgY29udmVydCBpdCB0byBhIFlvdVR1YmUKICogdXBsb2FkIHdpdGggaXRzIG93biB0aXRsZSBoZXVyaXN0aWMsIHdoaWNoIGlzIHdoYXQgcHJvZHVjZWQg",
    "Y29uY2VydC9mYW4KICogdmlkZW9zIGFuZCBjZW5zb3JlZCBtYXRjaGVzLiBLZWVwaW5nIFlvdVR1YmUgZmlyc3QgYXZvaWRzIHRoYXQgY29udmVyc2lvbi4K",
    "ICovCmV4cG9ydCBjb25zdCBTRUFSQ0hfU09VUkNFUyA9IFsKICAneXRzZWFyY2gnLAogICdzY3NlYXJjaCcsCiAgJ3Nwc2VhcmNoJywKICAnZHpzZWFyY2gn",
    "LAogICdhbXNlYXJjaCcKXSBhcyBjb25zdAoKZXhwb3J0IHR5cGUgUmVzb2x2ZVdpdGhGYWxsYmFja1Jlc3VsdCA9IHsKICB0cmFja3M/OiB1bmtub3duW10K",
    "ICBsb2FkVHlwZT86IHN0cmluZwogIHNvdXJjZT86IHN0cmluZwp9Cgpjb25zdCBpc0h0dHBVcmwgPSAocXVlcnk6IHN0cmluZykgPT4gL15odHRwcz86XC9c",
    "Ly9pLnRlc3QocXVlcnkudHJpbSgpKQoKY29uc3QgVklERU9fVElUTEVfUEFUVEVSTlMgPSBbCiAgL1xib2ZmaWNpYWxccysoPzptdXNpY1xzKyk/dmlkZW9c",
    "Yi9pLAogIC9cYm11c2ljXHMrdmlkZW9cYi9pLAogIC9cYnZpZGVvXHMqY2xpcFxiL2ksCiAgL1xiKD86bVwvdnxtdilcYi9pLAogIC9cYmNsaXBccytvZmZp",
    "Y2llbFxiL2ksCiAgL1xidltpw61dZGVvXHMrb2ZpY2lhbFxiL2ksCiAgL1xidmlkZW9jbGlwXGIvaSwKICAvXGJwZXJmb3JtYW5jZVxzK3ZpZGVvXGIvaSwK",
    "ICAv5a6Y5pa5XHMqKD86bXZ8bXVzaWNccyp2aWRlbykvaSwKICAv666k7KeB67mE65SU7JikL2kKXQoKY29uc3QgQVVESU9fVEVYVF9TQ09SRVM6IEFycmF5",
    "PFtSZWdFeHAsIG51bWJlcl0+ID0gWwogIFsvXGJ0b3BpY1xiL2ksIDUwXSwKICBbL1xib2ZmaWNpYWxccythdWRpb1xiL2ksIDQ1XSwKICBbL1xiYXV0b1st",
    "IF0/Z2VuZXJhdGVkXGIvaSwgMzVdLAogIFsvXGJhdWRpb1xiL2ksIDMwXSwKICBbL1xibHlyaWMoPzpzfFxzK3ZpZGVvKT9cYi9pLCAxNV0sCiAgWy9cYnZp",
    "c3VhbGlbc3pdZXJcYi9pLCAxMl0sCiAgWy9cYmZ1bGxccythbGJ1bVxiL2ksIDhdCl0KCmNvbnN0IHJlYWRUcmFja1RleHQgPSAodHJhY2s6IHVua25vd24s",
    "IGtleTogJ3RpdGxlJyB8ICdhdXRob3InKTogc3RyaW5nID0+IHsKICBjb25zdCB2YWx1ZSA9IHRyYWNrIGFzCiAgICB8IHsKICAgICAgICBpbmZvPzogUmVj",
    "b3JkPHN0cmluZywgdW5rbm93bj4KICAgICAgICB0aXRsZT86IHVua25vd24KICAgICAgICBhdXRob3I/OiB1bmtub3duCiAgICAgIH0KICAgIHwgbnVsbAog",
    "ICAgfCB1bmRlZmluZWQKICBjb25zdCB0ZXh0ID0gdmFsdWU/LmluZm8/LltrZXldID8/IHZhbHVlPy5ba2V5XQogIHJldHVybiB0eXBlb2YgdGV4dCA9PT0g",
    "J3N0cmluZycgPyB0ZXh0IDogJycKfQoKZXhwb3J0IGNvbnN0IHNjb3JlVHJhY2tGb3JBdWRpbyA9ICh0cmFjazogdW5rbm93bik6IG51bWJlciA9PiB7CiAg",
    "Y29uc3QgdGl0bGUgPSByZWFkVHJhY2tUZXh0KHRyYWNrLCAndGl0bGUnKQogIGNvbnN0IGF1dGhvciA9IHJlYWRUcmFja1RleHQodHJhY2ssICdhdXRob3In",
    "KQogIGNvbnN0IGhheXN0YWNrID0gYCR7dGl0bGV9ICR7YXV0aG9yfWAKICBsZXQgc2NvcmUgPSAwCgogIGlmIChWSURFT19USVRMRV9QQVRURVJOUy5zb21l",
    "KChwYXR0ZXJuKSA9PiBwYXR0ZXJuLnRlc3QoaGF5c3RhY2spKSkgewogICAgc2NvcmUgLT0gMTAwCiAgfQoKICBmb3IgKGNvbnN0IFtwYXR0ZXJuLCB3ZWln",
    "aHRdIG9mIEFVRElPX1RFWFRfU0NPUkVTKSB7CiAgICBpZiAocGF0dGVybi50ZXN0KGhheXN0YWNrKSkgc2NvcmUgKz0gd2VpZ2h0CiAgfQoKICBpZiAoL1xi",
    "bGl2ZVxiL2kudGVzdChoYXlzdGFjaykpIHNjb3JlIC09IDIwCiAgaWYgKC9cYnJlYWN0aW9uXGIvaS50ZXN0KGhheXN0YWNrKSkgc2NvcmUgLT0gODAKICBp",
    "ZiAoL1xidmV2b1xiL2kudGVzdChhdXRob3IpKSBzY29yZSAtPSA1CgogIHJldHVybiBzY29yZQp9CgovKioKICogUHJlZmVyIGF1ZGlvLW9ubHkgdXBsb2Fk",
    "cyAoVG9waWMvYXV0by1nZW5lcmF0ZWQvb2ZmaWNpYWwgYXVkaW8pIGFuZCBkcm9wCiAqIG9mZmljaWFsIG11c2ljIHZpZGVvcyB3aGVuIGF0IGxlYXN0IG9u",
    "ZSBhdWRpbyByZXN1bHQgZXhpc3RzLiBJZiBhIHNvdXJjZQogKiBvbmx5IHJldHVybnMgdmlkZW9zLCB0aGV5IGFyZSBrZXB0IGFzIGEgbGFzdCByZXNvcnQg",
    "c28gcGxheWJhY2sgc3RpbGwgd29ya3MuCiAqLwpleHBvcnQgY29uc3QgcmFua1NlYXJjaFRyYWNrcyA9IDxUPih0cmFja3M6IFRbXSk6IFRbXSA9PiB7CiAg",
    "aWYgKHRyYWNrcy5sZW5ndGggPD0gMSkgcmV0dXJuIHRyYWNrcwoKICBjb25zdCBzY29yZWQgPSB0cmFja3MubWFwKCh0cmFjaywgaW5kZXgpID0+ICh7CiAg",
    "ICB0cmFjaywKICAgIGluZGV4LAogICAgc2NvcmU6IHNjb3JlVHJhY2tGb3JBdWRpbyh0cmFjaykKICB9KSkKICBjb25zdCBwcmVmZXJyZWQgPSBzY29yZWQu",
    "ZmlsdGVyKChlbnRyeSkgPT4gZW50cnkuc2NvcmUgPj0gMCkKICBjb25zdCBwb29sID0gcHJlZmVycmVkLmxlbmd0aCA/IHByZWZlcnJlZCA6IHNjb3JlZAoK",
    "ICByZXR1cm4gcG9vbAogICAgLnNvcnQoKGxlZnQsIHJpZ2h0KSA9PiByaWdodC5zY29yZSAtIGxlZnQuc2NvcmUgfHwgbGVmdC5pbmRleCAtIHJpZ2h0Lmlu",
    "ZGV4KQogICAgLm1hcCgoZW50cnkpID0+IGVudHJ5LnRyYWNrKQp9CgpleHBvcnQgY29uc3QgaGFzUHJlZmVycmVkQXVkaW9UcmFja3MgPSAodHJhY2tzOiB1",
    "bmtub3duW10pOiBib29sZWFuID0+CiAgdHJhY2tzLnNvbWUoKHRyYWNrKSA9PiBzY29yZVRyYWNrRm9yQXVkaW8odHJhY2spID49IDApCgpleHBvcnQgY29u",
    "c3QgcmVzb2x2ZVdpdGhGYWxsYmFjayA9IGFzeW5jICh7CiAgY2xpZW50LAogIHF1ZXJ5LAogIHJlcXVlc3RlciwKICBzb3VyY2UsCiAgdGltZW91dE1zID0g",
    "MTVfMDAwLAogIHRvdGFsVGltZW91dE1zCn06IHsKICBjbGllbnQ6IEFxdWFDbGllbnRMaWtlCiAgcXVlcnk6IHN0cmluZwogIHJlcXVlc3RlcjogVXNlckxp",
    "a2UKICBzb3VyY2U/OiBzdHJpbmcKICB0aW1lb3V0TXM/OiBudW1iZXIKICB0b3RhbFRpbWVvdXRNcz86IG51bWJlcgp9KTogUHJvbWlzZTxSZXNvbHZlV2l0",
    "aEZhbGxiYWNrUmVzdWx0PiA9PiB7CiAgY29uc3QgdHJpbW1lZCA9IHF1ZXJ5LnRyaW0oKQogIC8vIFRyeSB0aGUgY2FsbGVyJ3Mgc291cmNlIGZpcnN0LCB0",
    "aGVuIGV2ZXJ5IHJlbWFpbmluZyBzb3VyY2Ugc28gYSBtaXNzaW5nCiAgLy8gTm9kZUxpbmsgc291cmNlIG1hbmFnZXIgKGUuZy4gWW91VHViZSBkb3duKSBk",
    "b2VzIG5vdCBoaWRlIGFsbCByZXN1bHRzLgogIGNvbnN0IGNhbmRpZGF0ZXM6IEFycmF5PHN0cmluZyB8IHVuZGVmaW5lZD4gPSBzb3VyY2UKICAgID8gW3Nv",
    "dXJjZSwgLi4uU0VBUkNIX1NPVVJDRVMuZmlsdGVyKChjYW5kaWRhdGUpID0+IGNhbmRpZGF0ZSAhPT0gc291cmNlKV0KICAgIDogaXNIdHRwVXJsKHRyaW1t",
    "ZWQpCiAgICAgID8gW3VuZGVmaW5lZF0KICAgICAgOiBbLi4uU0VBUkNIX1NPVVJDRVNdCgogIGxldCBsYXN0RXJyb3I6IHVua25vd24gPSBudWxsCiAgbGV0",
    "IGxhc3RSZXN1bHQ6IFJlc29sdmVXaXRoRmFsbGJhY2tSZXN1bHQgfCBudWxsID0gbnVsbAogIGNvbnN0IGRlYWRsaW5lID0gdG90YWxUaW1lb3V0TXMgPyBE",
    "YXRlLm5vdygpICsgdG90YWxUaW1lb3V0TXMgOiBudWxsCgogIGZvciAoY29uc3QgY2FuZGlkYXRlIG9mIGNhbmRpZGF0ZXMpIHsKICAgIGNvbnN0IHJlbWFp",
    "bmluZyA9IGRlYWRsaW5lID8gZGVhZGxpbmUgLSBEYXRlLm5vdygpIDogdGltZW91dE1zCiAgICBpZiAocmVtYWluaW5nIDw9IDApIGJyZWFrCiAgICBjb25z",
    "dCBidWRnZXQgPSBNYXRoLm1pbih0aW1lb3V0TXMsIHJlbWFpbmluZykKCiAgICB0cnkgewogICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3aXRoVGltZW91",
    "dCgKICAgICAgICBjbGllbnQuYXF1YS5yZXNvbHZlKHsKICAgICAgICAgIHF1ZXJ5OiB0cmltbWVkLAogICAgICAgICAgcmVxdWVzdGVyLAogICAgICAgICAg",
    "Li4uKGNhbmRpZGF0ZSA/IHsgc291cmNlOiBjYW5kaWRhdGUgfSA6IHt9KQogICAgICAgIH0pLAogICAgICAgIGJ1ZGdldCwKICAgICAgICBgTm9kZUxpbmsg",
    "JHtjYW5kaWRhdGUgfHwgJ3RyYWNrJ30gcmVzb2x2ZWAKICAgICAgKQogICAgICBjb25zdCB0cmFja3MgPSBBcnJheS5pc0FycmF5KHJlc3VsdD8udHJhY2tz",
    "KSA/IHJlc3VsdC50cmFja3MgOiBbXQogICAgICBpZiAodHJhY2tzLmxlbmd0aCkgewogICAgICAgIGNvbnN0IGlzU2VhcmNoID0gQm9vbGVhbihjYW5kaWRh",
    "dGUpCiAgICAgICAgY29uc3QgcmFua2VkID0gaXNTZWFyY2ggPyByYW5rU2VhcmNoVHJhY2tzKHRyYWNrcykgOiB0cmFja3MKICAgICAgICBjb25zdCBwYXls",
    "b2FkID0geyAuLi5yZXN1bHQsIHRyYWNrczogcmFua2VkLCBzb3VyY2U6IGNhbmRpZGF0ZSB9CgogICAgICAgIGlmICgKICAgICAgICAgIChwcm9jZXNzLmVu",
    "di5OT0RFTElOS19UUkFDRSA/PyBwcm9jZXNzLmVudi5BUVVBTElOS19UUkFDRSkgPT09ICd0cnVlJwogICAgICAgICkgewogICAgICAgICAgY29uc29sZS5s",
    "b2coCiAgICAgICAgICAgIGBbU2VhcmNoXSAke2NhbmRpZGF0ZSB8fCAndHJhY2snfSByZXN1bHRzPSR7dHJhY2tzLmxlbmd0aH0gYXVkaW89JHtyYW5rZWQu",
    "bGVuZ3RofWAKICAgICAgICAgICkKICAgICAgICB9CgogICAgICAgIGlmICghaXNTZWFyY2ggfHwgaGFzUHJlZmVycmVkQXVkaW9UcmFja3ModHJhY2tzKSkg",
    "cmV0dXJuIHBheWxvYWQKICAgICAgICBsYXN0UmVzdWx0ID0gcGF5bG9hZAogICAgICAgIGNvbnRpbnVlCiAgICAgIH0KICAgICAgbGFzdFJlc3VsdCA9IHsg",
    "Li4ucmVzdWx0LCBzb3VyY2U6IGNhbmRpZGF0ZSB9CiAgICB9IGNhdGNoIChlcnJvcikgewogICAgICBsYXN0RXJyb3IgPSBlcnJvcgogICAgfQogIH0KCiAg",
    "aWYgKGxhc3RSZXN1bHQpIHJldHVybiBsYXN0UmVzdWx0CiAgaWYgKGxhc3RFcnJvcikgdGhyb3cgbGFzdEVycm9yCiAgcmV0dXJuIHsgbG9hZFR5cGU6ICdl",
    "bXB0eScsIHRyYWNrczogW10gfQp9Cgpjb25zdCBzbGVlcCA9IChtczogbnVtYmVyKSA9PgogIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7CiAg",
    "ICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKQogIH0pCgovKioKICogU3RhcnRzIHBsYXliYWNrIHNhZmVseS4KICoKICogQXF1YWxpbmsncyBgcGxheWVyLnBs",
    "YXkoKWAgd2l0aCBubyBhcmd1bWVudCAqKmRlcXVldWVzKiogYSB0cmFjaywgc28gaXQgbXVzdAogKiBiZSBjYWxsZWQgZXhhY3RseSBvbmNlLiBDYWxsaW5n",
    "IGl0IHJlcGVhdGVkbHkgZHJhaW5zIHRoZSBxdWV1ZSBhbmQgcmVwbGFjZXMKICogdGhlIGN1cnJlbnQgdHJhY2ssIHdoaWNoIGlzIHdoeSBwbGF5ZXJzIGFw",
    "cGVhcmVkIHRvICJjcmFzaCIgYW5kIHN0b3BwZWQKICogcHJvZHVjaW5nIGF1ZGlvLiBMaWtld2lzZSBgcGxheWVyLmNvbm5lY3QoKWAgcmVzZXRzIHRoZSB2",
    "b2ljZSBzdGF0ZSwgc28gaXQgaXMKICogb25seSByZS1zZW50IGEgY291cGxlIG9mIHRpbWVzIHdoZW4gdGhlIHZvaWNlIGdhdGV3YXkgbmV2ZXIgY29tZXMg",
    "dXAuCiAqLwpleHBvcnQgY29uc3QgZW5zdXJlUGxheWJhY2tTdGFydGVkID0gYXN5bmMgKAogIHBsYXllcjogUGxheWVyTGlrZSwKICB0aW1lb3V0TXMgPSA2",
    "XzAwMAopOiBQcm9taXNlPGJvb2xlYW4+ID0+IHsKICBpZiAoIXBsYXllciB8fCBwbGF5ZXIuZGVzdHJveWVkKSByZXR1cm4gZmFsc2UKICBpZiAocGxheWVy",
    "LnBsYXlpbmcgJiYgcGxheWVyLmNvbm5lY3RlZCkgcmV0dXJuIHRydWUKCiAgY29uc3QgaGFzUXVldWVkID0gKHBsYXllci5xdWV1ZT8uc2l6ZSA/PyAwKSA+",
    "IDAKICBpZiAoIWhhc1F1ZXVlZCAmJiAhcGxheWVyLmN1cnJlbnQpIHJldHVybiBmYWxzZQoKICBjb25zdCBzdGFydGVkQXQgPSBEYXRlLm5vdygpCgogIGlm",
    "ICghcGxheWVyLnBsYXlpbmcpIHsKICAgIHRyeSB7CiAgICAgIGF3YWl0IHBsYXllci5wbGF5Py4oKQogICAgfSBjYXRjaCAoZXJyb3IpIHsKICAgICAgY29u",
    "c3QgY29kZSA9IGdldEVycm9yQ29kZShlcnJvcikKICAgICAgaWYgKGNvZGUgIT09IDEwMDY1ICYmIGNvZGUgIT09IDEwMDA4KSB7CiAgICAgICAgY29uc29s",
    "ZS5lcnJvcignW3BsYXliYWNrXSBwbGF5KCkgZmFpbGVkOicsIGVycm9yKQogICAgICAgIHJldHVybiBmYWxzZQogICAgICB9CiAgICB9CiAgfQoKICAvLyBg",
    "cGxheSgpYCBtYXJrcyB0aGUgcGxheWVyIGFzIHBsYXlpbmcgaW1tZWRpYXRlbHksIGV2ZW4gd2hlbiB0aGUgdm9pY2UKICAvLyBjb25uZWN0aW9uIGlzIHN0",
    "aWxsIGJlaW5nIGVzdGFibGlzaGVkIChkZWZlcnJlZCBzdGFydCkuCiAgaWYgKHBsYXllci5wbGF5aW5nICYmIHBsYXllci5jb25uZWN0ZWQpIHJldHVybiB0",
    "cnVlCgogIGNvbnN0IGRlYWRsaW5lID0gc3RhcnRlZEF0ICsgdGltZW91dE1zCgogIHdoaWxlICghcGxheWVyLmRlc3Ryb3llZCAmJiBEYXRlLm5vdygpIDwg",
    "ZGVhZGxpbmUpIHsKICAgIGlmIChwbGF5ZXIuY29ubmVjdGVkKSByZXR1cm4gdHJ1ZQogICAgYXdhaXQgc2xlZXAoNDAwKQogIH0KCiAgY29uc3QgY29ubmVj",
    "dGVkID0gQm9vbGVhbihwbGF5ZXIuY29ubmVjdGVkKQogIGNvbnN0IHBsYXlpbmcgPSBCb29sZWFuKHBsYXllci5wbGF5aW5nKQoKICBjb25zb2xlLmVycm9y",
    "KCdbcGxheWJhY2tdIFZvaWNlIGNvbm5lY3Rpb24gZGlkIG5vdCBlc3RhYmxpc2gnLCB7CiAgICBndWlsZElkOiBwbGF5ZXIuZ3VpbGRJZCA/PyAndW5rbm93",
    "bicsCiAgICB2b2ljZUNoYW5uZWw6IHBsYXllci52b2ljZUNoYW5uZWwgPz8gbnVsbCwKICAgIGNvbm5lY3RlZCwKICAgIHBsYXlpbmcsCiAgICBwYXVzZWQ6",
    "IEJvb2xlYW4ocGxheWVyLnBhdXNlZCksCiAgICBkZXN0cm95ZWQ6IEJvb2xlYW4ocGxheWVyLmRlc3Ryb3llZCksCiAgICBxdWV1ZVNpemU6IHBsYXllci5x",
    "dWV1ZT8uc2l6ZSA/PyAwCiAgfSkKCiAgLy8gUGxheWJhY2sgd2FzIGFjY2VwdGVkIGJ5IHRoZSBub2RlIGV2ZW4gaWYgdGhlIHZvaWNlIGZsYWcgbGFnZ2Vk",
    "IGJlaGluZC4KICByZXR1cm4gcGxheWluZyB8fCBjb25uZWN0ZWQKfQoKZXhwb3J0IGNvbnN0IG1heWJlU3RhcnRQbGF5YmFjayA9IGFzeW5jICgKICBwbGF5",
    "ZXI6IFBsYXllckxpa2UKKTogUHJvbWlzZTxib29sZWFuPiA9PiB7CiAgaWYgKAogICAgIXBsYXllciB8fAogICAgcGxheWVyLmRlc3Ryb3llZCB8fAogICAg",
    "IXBsYXllci5xdWV1ZSB8fAogICAgKHBsYXllci5xdWV1ZS5zaXplID8/IDApIDw9IDAKICApIHsKICAgIHJldHVybiBmYWxzZQogIH0KCiAgaWYgKHBsYXll",
    "ci5wYXVzZWQpIHsKICAgIHRyeSB7CiAgICAgIGF3YWl0IHBsYXllci5wYXVzZT8uKGZhbHNlKQogICAgfSBjYXRjaCB7fQogIH0KCiAgcmV0dXJuIGVuc3Vy",
    "ZVBsYXliYWNrU3RhcnRlZChwbGF5ZXIpCn0KCmV4cG9ydCBjb25zdCByZXNvbHZlQW5kUXVldWUgPSBhc3luYyAoewogIGNsaWVudCwKICBwbGF5ZXIsCiAg",
    "cXVlcnksCiAgcmVxdWVzdGVyLAogIHNvdXJjZQp9OiBSZXNvbHZlQW5kUXVldWVPcHRpb25zKSA9PiB7CiAgY29uc3QgY2FjaGVLZXkgPSAoc291cmNlID8g",
    "YCR7c291cmNlfTpgIDogJycpICsgcXVlcnkudG9Mb3dlckNhc2UoKS50cmltKCkKICBjb25zdCBjYWNoZWQgPSBSRVNPTFZFX0NBQ0hFLmdldChjYWNoZUtl",
    "eSkKICBpZiAoY2FjaGVkKSB7CiAgICBjb25zdCBsb2FkVHlwZSA9IGNhY2hlZC5sb2FkVHlwZQogICAgY29uc3QgYWRkZWQgPQogICAgICBsb2FkVHlwZSA9",
    "PT0gJ3BsYXlsaXN0JwogICAgICAgID8gY2FjaGVkLnRyYWNrcwogICAgICAgIDogY2FjaGVkLnRyYWNrc1swXQogICAgICAgICAgPyBbY2FjaGVkLnRyYWNr",
    "c1swXV0KICAgICAgICAgIDogW10KICAgIGNvbnN0IHF1ZXVlID0gcGxheWVyLnF1ZXVlCiAgICBmb3IgKGNvbnN0IHRyYWNrIG9mIGFkZGVkKSB7CiAgICAg",
    "IGlmICh0eXBlb2YgcXVldWU/LmFkZCA9PT0gJ2Z1bmN0aW9uJykgcXVldWUuYWRkKHRyYWNrKQogICAgfQogICAgcmV0dXJuIHsgcmVzdWx0OiBjYWNoZWQu",
    "cmVzdWx0LCBhZGRlZCwgbG9hZFR5cGUgfQogIH0KCiAgY29uc3QgcmVzdWx0ID0gYXdhaXQgcmVzb2x2ZVdpdGhGYWxsYmFjayh7CiAgICBjbGllbnQsCiAg",
    "ICBxdWVyeSwKICAgIHJlcXVlc3RlciwKICAgIC4uLihzb3VyY2UgPyB7IHNvdXJjZSB9IDoge30pCiAgfSkKICBjb25zdCB0cmFja3MgPSBBcnJheS5pc0Fy",
    "cmF5KHJlc3VsdD8udHJhY2tzKSA/IHJlc3VsdC50cmFja3MgOiBbXQogIGlmICghdHJhY2tzLmxlbmd0aCkgewogICAgcmV0dXJuIHsgcmVzdWx0LCBhZGRl",
    "ZDogW10sIGxvYWRUeXBlOiBTdHJpbmcocmVzdWx0Py5sb2FkVHlwZSB8fCAnJykgfQogIH0KICBjb25zdCBsb2FkVHlwZSA9IFN0cmluZyhyZXN1bHQ/Lmxv",
    "YWRUeXBlIHx8ICcnKS50b0xvd2VyQ2FzZSgpCiAgY29uc3QgYWRkZWQgPSBsb2FkVHlwZSA9PT0gJ3BsYXlsaXN0JyA/IHRyYWNrcyA6IHRyYWNrc1swXSA/",
    "IFt0cmFja3NbMF1dIDogW10KICBjb25zdCBxdWV1ZSA9IHBsYXllci5xdWV1ZQogIGZvciAoY29uc3QgdHJhY2sgb2YgYWRkZWQpIHsKICAgIGlmICh0eXBl",
    "b2YgcXVldWU/LmFkZCA9PT0gJ2Z1bmN0aW9uJykgewogICAgICBxdWV1ZS5hZGQodHJhY2spCiAgICB9CiAgfQogIFJFU09MVkVfQ0FDSEUuc2V0KGNhY2hl",
    "S2V5LCB7IHRyYWNrczogYWRkZWQsIGxvYWRUeXBlLCByZXN1bHQgfSkKICByZXR1cm4geyByZXN1bHQsIGFkZGVkLCBsb2FkVHlwZSB9Cn0KCmV4cG9ydCBj",
    "b25zdCBlbnN1cmVNZW1iZXJDYW5Db250cm9sUGxheWVyID0gYXN5bmMgKAogIGludGVyYWN0aW9uOiBJbnRlcmFjdGlvbkxpa2UsCiAgcGxheWVyOiBQbGF5",
    "ZXJMaWtlLAogIG9wdGlvbnM6IHsgcmVxdWVzdGVyT25seT86IGJvb2xlYW4gfSA9IHt9CikgPT4gewogIGNvbnN0IG1lbWJlclZvaWNlID0gYXdhaXQgZ2V0",
    "TWVtYmVyVm9pY2VTdGF0ZShpbnRlcmFjdGlvbikKICBjb25zdCBtZW1iZXJWb2ljZUNoYW5uZWxJZCA9IG1lbWJlclZvaWNlPy5jaGFubmVsSWQgfHwgbnVs",
    "bAogIGNvbnN0IHBsYXllclZvaWNlQ2hhbm5lbElkID0gZ2V0UGxheWVyVm9pY2VDaGFubmVsSWQocGxheWVyKQogIGNvbnN0IHJlcXVlc3RlcklkID0gKAog",
    "ICAgcGxheWVyPy5jdXJyZW50Py5yZXF1ZXN0ZXIgYXMgeyBpZD86IHN0cmluZyB9IHwgdW5kZWZpbmVkCiAgKT8uaWQKICBjb25zdCBhdXRob3JpemF0aW9u",
    "ID0gYXV0aG9yaXplVm9pY2VDb250cm9sKHsKICAgIGd1aWxkSWQ6IGludGVyYWN0aW9uLmd1aWxkSWQsCiAgICBtZW1iZXJDaGFubmVsSWQ6IG1lbWJlclZv",
    "aWNlQ2hhbm5lbElkLAogICAgcGxheWVyQ2hhbm5lbElkOiBwbGF5ZXJWb2ljZUNoYW5uZWxJZCwKICAgIGhhc1BsYXllcjogdHJ1ZSwKICAgIHJlcXVlc3Rl",
    "ck9ubHk6IEJvb2xlYW4ob3B0aW9ucy5yZXF1ZXN0ZXJPbmx5KSwKICAgIG1lbWJlcklkOiBpbnRlcmFjdGlvbi51c2VyLmlkLAogICAgcmVxdWVzdGVySWQ6",
    "IHJlcXVlc3RlcklkID8/IG51bGwKICB9KQogIGlmICghYXV0aG9yaXphdGlvbi5vaykgewogICAgY29uc3QgcmVhc29uID0KICAgICAgYXV0aG9yaXphdGlv",
    "bi5yZWFzb24gPT09ICdyZXF1ZXN0ZXInCiAgICAgICAgPyAnWW91IGFyZSBub3QgYWxsb3dlZCB0byB1c2UgdGhpcyBidXR0b24uJwogICAgICAgIDogYXV0",
    "aG9yaXphdGlvbi5yZWFzb24gPT09ICdwbGF5ZXItY2hhbm5lbCcKICAgICAgICAgID8gJ1lvdSBtdXN0IGJlIGluIHRoZSBzYW1lIHZvaWNlIGNoYW5uZWwg",
    "YXMgdGhlIHBsYXllci4nCiAgICAgICAgICA6ICdZb3UgbXVzdCBiZSBpbiBhIHZvaWNlIGNoYW5uZWwgdG8gdXNlIHRoaXMgYnV0dG9uLicKICAgIHJldHVy",
    "biB7CiAgICAgIG9rOiBmYWxzZSwKICAgICAgcmVhc29uCiAgICB9CiAgfQogIHJldHVybiB7IG9rOiB0cnVlLCBtZW1iZXJWb2ljZUNoYW5uZWxJZCwgcGxh",
    "eWVyVm9pY2VDaGFubmVsSWQgfQp9Cg=="
) -join ''))

if ($content -notmatch [regex]::Escape('SEARCH_SOURCES')) {
    Write-Host 'Payload looks wrong - aborting.' -ForegroundColor Red
    exit 1
}

# ---- 1. restore playback.ts ----------------------------------------------
$target = Join-Path $BotPath 'src\shared\playback.ts'
if ((Test-Path -LiteralPath $target)) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    Copy-Item -LiteralPath $target -Destination "$target.bak-$stamp"
}
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($target, $content, $utf8)
Write-Host '  playback.ts restored' -ForegroundColor Green

# ---- 2. delete the experiment --------------------------------------------
$stale = Join-Path $BotPath 'src\shared\spotifyAudio.ts'
if (Test-Path -LiteralPath $stale) {
    Remove-Item -LiteralPath $stale -Force
    Write-Host '  spotifyAudio.ts deleted' -ForegroundColor Green
} else {
    Write-Host '  spotifyAudio.ts already absent' -ForegroundColor DarkGray
}

# ---- 2b. drop the stale command cache -------------------------------------
# Seyfert caches uploaded slash commands in commands.json. That cache still held
# the removed /play "source" option, so Discord kept showing it. Deleting the
# cache forces a fresh upload on the next start.
$cmdCache = Join-Path $BotPath 'commands.json'
if (Test-Path -LiteralPath $cmdCache) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    Copy-Item -LiteralPath $cmdCache -Destination "$cmdCache.bak-$stamp"
    Remove-Item -LiteralPath $cmdCache -Force
    Write-Host '  commands.json cleared (slash commands re-upload on next start)' -ForegroundColor Green
} else {
    Write-Host '  commands.json already absent' -ForegroundColor DarkGray
}

# ---- 3. clean .env --------------------------------------------------------
$envFile = Join-Path $BotPath '.env'
if (Test-Path -LiteralPath $envFile) {
    $lines = [IO.File]::ReadAllLines($envFile)
    $kept = $lines | Where-Object { $_ -notmatch '^SPOTIFY_AUDIO_MATCH=' -and $_ -notmatch 'Re-match Spotify tracks' -and $_ -notmatch 'Opt-in: re-match Spotify' }
    [IO.File]::WriteAllText($envFile, (($kept -join "`r`n") + "`r`n"), $utf8)
    Write-Host '  .env cleaned' -ForegroundColor Green
}

# ---- 4. verify ------------------------------------------------------------
Write-Host ''
Write-Host 'Verification'
$pb = [IO.File]::ReadAllText($target)
Write-Host ("  playback has spotify matcher = " + ($pb -match 'preferSpotifyAudioMatch'))
Write-Host ("  playback has search sources  = " + ($pb -match 'SEARCH_SOURCES'))
Write-Host ("  spotifyAudio.ts removed      = " + (-not (Test-Path -LiteralPath $stale)))
Write-Host ("  commands.json cleared        = " + (-not (Test-Path -LiteralPath $cmdCache)))

Write-Host ''
Write-Host 'DONE. Restart the bot - lag and YouTube metadata behaviour return to normal.' -ForegroundColor Green
