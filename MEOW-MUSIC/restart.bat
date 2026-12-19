@echo off
setlocal
title MEOW MUSIC - Restart
cd /d "%~dp0"

set "HERE=%~dp0"
echo [MEOW MUSIC] stopping the running bot...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$root = [regex]::Escape('%HERE%');" ^
  "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" | Where-Object { $_.CommandLine -match $root -and $_.CommandLine -match 'start\.bat' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "Start-Sleep -Milliseconds 800;" ^
  "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match $root -and $_.CommandLine -match 'index\.ts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

echo [MEOW MUSIC] starting again...
start "" "%~dp0start.bat"
echo Done. The new window is starting the bot.
timeout /t 3 /nobreak >nul
