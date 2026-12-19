@echo off
setlocal
title MEOW MUSIC
cd /d "%~dp0"

if not exist "node_modules" (
  echo [MEOW MUSIC] node_modules is missing. Run: npm install
  pause
  exit /b 1
)

set "TSX=%~dp0node_modules\.bin\tsx.cmd"
if not exist "%TSX%" (
  echo [MEOW MUSIC] tsx not found. Run: npm install
  pause
  exit /b 1
)

set /a RESTARTS=0

:loop
echo.
echo ==========================================
echo   MEOW MUSIC  -  starting  ^(run %RESTARTS%^)
echo ==========================================
echo.

call "%TSX%" "%~dp0index.ts"
set /a RESTARTS+=1

echo.
echo [MEOW MUSIC] stopped or crashed. Restarting in 5 seconds...
echo              ^(Ctrl+C twice to quit^)
timeout /t 5 /nobreak >nul
goto loop
